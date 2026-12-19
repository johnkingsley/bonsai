// =================================================================================
// Identify the client behind each HTTP request, enforce rate limits and report
// security events for the Bonsai server.
// =================================================================================

// In production, Apache sets X-Bonsai-Client-IP to the connecting address.
// Only the Docker gateway is trusted to forward that header.

import { isIP } from 'node:net'

const proxy = process.env.TRUSTED_PROXY_IP
if (proxy && !isIP(proxy)) throw Error('TRUSTED_PROXY_IP must be a single IP address')

// =================================================================================
// Reject invalid or scoped addresses and convert mapped IPv4 addresses to the
// same form used by direct IPv4 connections.
//
// @param ip - Address string from the socket or trusted header, possibly absent.
// =================================================================================
function normalize(ip) {
  if (!isIP(ip) || ip.includes('%')) return null
  if (ip.startsWith('::ffff:') && isIP(ip.slice(7)) === 4) return ip.slice(7)
  return ip
}

// =================================================================================
// Use the socket address in direct mode. In proxy mode, accept a client address
// only from the configured peer.
//
// @param req - HTTP request containing the socket and client address header.
// @param trusted - Trusted peer IP, defaulting to TRUSTED_PROXY_IP. Without a
//   proxy, use the socket address.
// =================================================================================
export function clientAddress(req, trusted = proxy) {
  const peer = normalize(req.socket.remoteAddress)
  if (!trusted) return peer
  if (!peer || peer !== trusted) return null
  return normalize(req.headers['x-bonsai-client-ip'])
}

// Per-client token buckets let several players share one household connection.
// Requests refill gradually. Evict the least recently used IP when full.
const policies = {
  requests: [240, 1200],
  accounts: [20, 20],
  rooms: [12, 12],
  joins: [30, 30],
  sessions: [40, 40],
  changes: [90, 120],
}

// =================================================================================
// Create an independent set of request budgets keyed by address and operation.
// =================================================================================
export function makeLimiter() {
  const clients = new Map()

  // Refill the budget using elapsed milliseconds. Spend one token or throw a 429
  // error with a retry delay in seconds.
  return function limit(ip, group, now = Date.now()) {
    let client = clients.get(ip)
    if (!client) {
      if (clients.size >= 20000) clients.delete(clients.keys().next().value)
      client = {}
    }
    clients.delete(ip)
    clients.set(ip, client)
    const [burst, perMinute] = policies[group]
    const bucket = (client[group] ??= { left: burst, at: now })
    bucket.left = Math.min(burst, bucket.left + (Math.max(0, now - bucket.at) * perMinute) / 60000)
    bucket.at = now
    if (bucket.left < 1) {
      throw Object.assign(Error('Too many requests. Please try again shortly.'), {
        client: true,
        status: 429,
        retry: Math.ceil(60 / perMinute),
      })
    }
    bucket.left--
  }
}

const limit = makeLimiter()

// =================================================================================
// Charge each operation and any new session against the appropriate budgets.
//
// @param ip - Verified client IP used to group requests.
// @param op - Requested API operation.
// @param newSession - Whether to charge the session budget as well.
// =================================================================================
export function throttle(ip, op, newSession) {
  if (op === 'login' || op === 'register') limit(ip, 'accounts')
  else if (op === 'create') limit(ip, 'rooms')
  else if (['recover', 'join', 'recovery'].includes(op)) limit(ip, 'joins')
  else if (op !== 'voice' && op !== 'view' && op !== 'home') limit(ip, 'changes')
  if (newSession) limit(ip, 'sessions')
}

// =================================================================================
// Attach the verified address to the request and apply the overall request limit
// before dispatch.
//
// @param req - Incoming HTTP request that receives the verified clientIP.
// =================================================================================
export function guard(req) {
  const ip = clientAddress(req)
  if (!ip) throw Object.assign(Error('Invalid proxy configuration.'), { client: true, status: 403 })
  req.clientIP = ip
  limit(ip, 'requests')
}

// =================================================================================
// Only fixed labels, never user input. Apache writes its own connection IP
// alongside this label in the dedicated log monitored by Fail2ban.
//
// @param req - Request carrying the verified client address.
// @param res - Response that receives the event header.
// @param event - Fixed server-defined event label for logging.
// =================================================================================
export function securityEvent(req, res, event) {
  res.setHeader('X-Bonsai-Event', event)
  console.info(new Date().toISOString(), 'bonsai', 'event=' + event, 'ip=' + req.clientIP)
}

// =================================================================================
// Translate recognized request failures into fixed event names and tell throttled
// clients when to retry.
//
// @param req - Request with the client address and attempted operation.
// @param res - Response that may receive event and retry headers.
// @param error - Failure carrying the status and any client or retry information.
// =================================================================================
export function recordFailure(req, res, error) {
  if (!req.clientIP) return
  if (error.status === 429) {
    res.setHeader('Retry-After', error.retry)
    securityEvent(req, res, 'rate_limited')
  } else if (error.status === 401) {
    securityEvent(req, res, 'hosting_denied')
  } else if (error.status === 403) {
    securityEvent(req, res, 'admin_denied')
  } else if (error.client && req.operation === 'login') {
    securityEvent(req, res, 'login_failed')
  } else if (error.client && req.operation === 'register') {
    securityEvent(req, res, 'registration_failed')
  } else if (error.client && req.operation === 'recover') {
    securityEvent(req, res, 'recovery_failed')
  } else if (error instanceof SyntaxError || error.status === 413) {
    securityEvent(req, res, 'invalid_request')
  }
}
