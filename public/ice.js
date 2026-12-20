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
// Decide whether the offerer needs to restart this pair. Give a previously
// connected browser time to recover from a temporary network interruption.
//
// @param peer - Current attempt, updated with the last connected time.
// @param signal - Latest remote description, if one has arrived.
// @param initiator - Whether this browser creates the offers for this pair.
// @param now - Current time in milliseconds since the Unix epoch.
// =================================================================================
export function failureReason(peer, signal, initiator, now) {
  const state = peer.pc.connectionState
  if (state === 'connected') peer.started = now
  if (initiator && signal?.round === peer.round && signal.failed) return 'Other participant reported failure'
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
