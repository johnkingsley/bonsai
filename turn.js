import { createHmac } from 'node:crypto'
import { readFileSync } from 'node:fs'

export function configureTurn({ TURN_HOST: host, TURN_PORT: port = '3478', TURN_SECRET_FILE: file }) {
  if (host === undefined && file === undefined) return null
  if (!file || !host || host.length > 253 || !host.split('.').every(
    (label) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)
  )) throw Error('TURN requires a valid TURN_HOST and TURN_SECRET_FILE')
  if (!/^[1-9][0-9]{0,4}$/.test(port) || Number(port) > 65535 ||
      Number(port) === 5349 || (Number(port) >= 49160 && Number(port) <= 49259)) {
    throw Error('TURN_PORT must be a valid port outside the TLS and relay ports')
  }
  const key = readFileSync(file, 'utf8').trim()
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error('Invalid TURN signing secret')
  const urls = [
    `turn:${host}:${port}?transport=udp`,
    `turn:${host}:${port}?transport=tcp`,
    `turns:${host}:5349?transport=tcp`,
  ]

  return function credentials(uid, self, acknowledged, now = Date.now()) {
    const seconds = Math.floor(now / 1000)
    if (!self.turnExpires || self.turnExpires <= seconds + 120) {
      self.turnExpires = seconds + 600
    }
    // Retry until acknowledged, even if the first renewal response was lost.
    if (acknowledged === self.turnExpires) return {}
    // Stable across re-joins for Coturn quotas, without exposing email or guest ID.
    const user = createHmac('sha256', key).update(uid).digest('hex').slice(0, 32)
    const username = self.turnExpires + ':' + user
    // Coturn REST authentication requires Base64 HMAC-SHA1 over the full username.
    const credential = createHmac('sha1', key).update(username).digest('base64')
    return { turnExpires: self.turnExpires, iceServers: [{ urls, username, credential }] }
  }
}
