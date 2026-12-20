// =================================================================================
// Coordinate ICE routes and retries for each pair of Bonsai voice participants.
// =================================================================================

// =================================================================================
// Check whether the current browser configuration includes a TURN transport.
//
// @param servers - Optional list of WebRTC servers with single or multiple URLs.
// =================================================================================
export function hasRelay(servers) {
  for (const server of servers ?? []) {
    for (const url of [server.urls].flat()) {
      if (/^turns?:/i.test(url)) return true
    }
  }
  return false
}

// =================================================================================
// Classify a configured ICE URL. Plain TURN defaults to UDP. Secure TURN uses TLS.
//
// @param url - One server URL supplied by Bonsai.
// =================================================================================
function transport(url) {
  if (/^turns:/i.test(url)) return 'tls'
  if (!/^turn:/i.test(url)) return 'stun'
  return /[?&]transport=tcp(?:&|$)/i.test(url) ? 'tcp' : 'udp'
}

// =================================================================================
// Build the browser settings for one attempt, including after credential renewal.
// Keep STUN for direct connections and avoid opening three sets of allocations.
//
// @param servers - Optional server list with credentials and one or more URLs.
// @param mode - 'udp' for direct and UDP routes, 'tcp' or 'tls' for relay only.
// =================================================================================
export function iceConfig(servers, mode) {
  const iceServers = []
  for (const server of servers ?? []) {
    const urls = [server.urls].flat().filter(

      // Keep the original URL and credentials together for this transport.
      url => transport(url) === mode || (mode === 'udp' && transport(url) === 'stun')
    )
    if (urls.length) iceServers.push({ ...server, urls })
  }
  return { iceServers, iceTransportPolicy: mode === 'udp' ? 'all' : 'relay' }
}

// =================================================================================
// Cycle back to direct routes after trying the available relay transports.
//
// @param servers - Optional list of servers configured for this browser.
// @param mode - Transport used by the failed connection.
// =================================================================================
export function nextMode(servers, mode) {
  if (mode === 'udp' && iceConfig(servers, 'tcp').iceServers.length) return 'tcp'
  if (mode !== 'tls' && iceConfig(servers, 'tls').iceServers.length) return 'tls'
  return 'udp'
}

// =================================================================================
// Give the relay time to release allocations. Bound the wait so a pair can
// recover automatically after a prolonged outage.
//
// @param failures - Number of consecutive failures including the current one.
// @param quota - Whether either browser reported allocation error 486.
// =================================================================================
export function retryDelay(failures, quota) {
  return Math.min(60000, (quota ? 10000 : 2000) * 2 ** Math.min(5, failures - 1))
}

// =================================================================================
// Decide whether the offerer needs to restart this pair. Give a previously
// connected browser time to recover from a temporary network interruption.
//
// @param peer - Current attempt, updated with the last connected time and failure count.
// @param signal - Latest remote description, if one has arrived.
// @param now - Current time in milliseconds since the Unix epoch.
// =================================================================================
export function failureReason(peer, signal, now) {
  const state = peer.pc.connectionState
  if (state === 'connected') {
    peer.started = now
    peer.failures = 0
  }
  if (signal?.round === peer.round && signal.failed) return 'Other participant reported failure'
  if (state === 'failed' || peer.pc.iceConnectionState === 'failed') return 'Connection failed'
  if (now - peer.started > 20000) return 'Connection timed out'
  return null
}

// =================================================================================
// Apply each new route once, after the description for its round is set. A
// rejected route should not prevent the browser from trying the remaining ones.
//
// @param peer - Current attempt whose browser connection, route set, completion
//   flag and diagnostic message may change.
// @param signal - Latest cumulative remote description, if available.
// =================================================================================
export async function receive(peer, signal) {
  const pc = peer.pc
  if (!pc.remoteDescription || signal?.round !== peer.round || peer.remoteComplete) return
  for (const candidate of signal.candidates ?? []) {
    if (peer.remote.has(candidate)) continue
    if (peer.remote.size >= 64) break
    peer.remote.add(candidate)
    try {
      await pc.addIceCandidate({ candidate, sdpMLineIndex: 0 })
    } catch {
      peer.issue = 'Browser rejected a remote network route'
    }
  }
  if (signal.complete) {
    peer.remoteComplete = true
    await pc.addIceCandidate(null)
  }
}
