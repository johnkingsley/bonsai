// =================================================================================
// Display local microphone levels, incoming audio levels and connection
// statistics while the voice diagnostics panel is visible.
// =================================================================================

// =================================================================================
// Summarize the audio route, packet loss in each direction and incoming energy.
// Read the selected transport, not unused TURN candidates gathered during setup.
//
// @param report - WebRTC statistics report returned by a peer connection's
//   getStats call.
// =================================================================================
export function describeStats(report) {
  const entries = [...report.values()]
  const transport = entries.find(

    // Find the transport that identifies its active pair of network endpoints.
    s => s.type === 'transport' && s.selectedCandidatePairId
  )
  const pair = report.get(transport?.selectedCandidatePairId) ??
    entries.find(

      // Fall back to a selected or successfully nominated pair on older browsers.
      s => s.type === 'candidate-pair' && (s.selected || (s.nominated && s.state === 'succeeded'))
    )
  const local = report.get(pair?.localCandidateId)
  const remote = report.get(pair?.remoteCandidateId)
  const relay = local?.candidateType === 'relay' || remote?.candidateType === 'relay'
  const route = relay ? 'TURN relay' : local && remote ? 'Direct' : 'Route unknown'

  // Look up an audio stream by the requested WebRTC statistics type.
  // Bonsai negotiates one audio transceiver per peer.
  const audio = type => entries.find(

    // Accept both current and older browser names for the media kind.
    s => s.type === type && (s.kind ?? s.mediaType) === 'audio'
  )
  const sent = audio('outbound-rtp')
  const received = audio('inbound-rtp')
  const feedback = report.get(sent?.remoteId) ?? audio('remote-inbound-rtp')
  return [
    route,
    'Sent ' + (sent?.packetsSent ?? '—') + ' packets · Lost at peer ' + (feedback?.packetsLost ?? '—'),
    'Received ' + (received?.packetsReceived ?? '—') + ' packets · Lost here ' + (received?.packetsLost ?? '—'),
    'Incoming energy ' + (received?.totalAudioEnergy?.toPrecision(3) ?? '—'),
  ].join('\n')
}

// =================================================================================
// Count relay candidates without exposing any participant's network addresses.
//
// @param routes - Set of ICE candidate lines for one end of the connection.
// =================================================================================
function relayCount(routes) {
  let count = 0
  for (const line of routes) {
    if (/\btyp relay\b/i.test(line)) count++
  }
  return count
}

// =================================================================================
// Explain the current attempt and the last failure without exposing addresses.
//
// @param peer - One participant's live audio connection and signaling progress.
// @param now - Current time in milliseconds since the Unix epoch, defaulting to
//   the browser clock.
// =================================================================================
export function describeConnection(peer, now = Date.now()) {
  const pc = peer.pc
  const lines = []
  if (peer.previous) lines.push('Last attempt · ' + peer.previous)
  if (!pc) {
    if (peer.retryAt) {
      const seconds = Math.max(0, Math.ceil((peer.retryAt - now) / 1000))
      lines.push(seconds ? 'Retrying in ' + seconds + ' s' : 'Retrying…')
    } else lines.push(peer.previous ? 'Waiting for the other participant to retry' : 'Waiting for an offer')
    return lines.join('\n')
  }
  const policy = peer.mode === 'udp' ? (peer.hasUdp ? 'Direct or TURN over UDP' : 'Direct only') :
    'TURN over ' + peer.mode.toUpperCase()
  lines.unshift(policy + ' · ICE ' + pc.iceConnectionState,
    'Local routes ' + peer.local.size + ' · Remote routes ' + peer.remote.size,
    'Relay routes · Local ' + relayCount(peer.local) + ' · Remote ' + relayCount(peer.remote))
  if (pc.connectionState !== 'connected') {
    if (peer.complete && !peer.local.size) lines.push(peer.mode !== 'udp' ? 'No TURN route found' : 'No local routes found')
    else if (!pc.remoteDescription) lines.push('Waiting for an answer')
    else if (peer.remoteComplete && !peer.remote.size) lines.push('No routes received from participant')
    if (peer.quota) lines.push('TURN allocation quota exceeded (486)')
    else if (peer.issue) lines.push(peer.issue)
  }
  return lines.join('\n')
}

// =================================================================================
// Append a diagnostics row and return its controls and next sampling time.
//
// @param parent - Parent element that receives the new diagnostics section.
// =================================================================================
function card(parent) {
  const el = document.createElement('section')
  el.innerHTML = '<strong><span></span><output aria-live="off"></output></strong><meter min="-60" max="0"></meter><div></div>'
  const [name, level, meter, info] = el.querySelectorAll('span, output, meter, div')
  parent.append(el)
  return { el, name, level, meter, info, next: 0 }
}

// =================================================================================
// Avoid rewriting the DOM when a reading has stayed the same.
//
// @param element - DOM element whose text may need updating.
// @param text - Plain text to display.
// =================================================================================
function show(element, text) {
  if (element.textContent !== text) element.textContent = text
}

// =================================================================================
// Reconnect the meter when a track changes and display its level in decibels or
// the reason no signal is available.
//
// @param row - Meter row whose track, audio nodes and displayed level are updated.
// @param context - AudioContext used to measure the signal.
// @param track - Current audio track, absent when the source is off.
// =================================================================================
function sample(row, context, track) {
  if (row.track !== track) {
    row.source?.disconnect()
    row.track = track
    row.source = row.analyser = null
    if (track?.readyState === 'live') {
      // Tap the track independently so the mic never plays through local speakers.
      row.source = context.createMediaStreamSource(new MediaStream([track]))
      row.analyser = context.createAnalyser()
      row.source.connect(row.analyser)
      row.samples = new Float32Array(row.analyser.fftSize)
    }
  }
  let label, db = -Infinity
  if (!track) label = 'Off'
  else if (track.readyState === 'ended') label = 'Ended'
  else if (track.muted || !track.enabled) label = 'Muted'
  else if (context.state !== 'running') label = 'Paused'
  else {
    row.analyser.getFloatTimeDomainData(row.samples)
    let sum = 0
    for (const value of row.samples) sum += value * value
    db = 10 * Math.log10(sum / row.samples.length)
    label = db < -60 ? '< −60 dB' : Math.round(db) + ' dB'
  }
  show(row.level, label)
  row.meter.value = Math.max(-60, db)
}

// =================================================================================
// Watch the voice controls and page visibility. Return a cleanup function for the
// caller to run when leaving audio.
//
// @param listeners - Participant list element containing the diagnostics panel.
// @param context - Active call's AudioContext.
// @param output - Gain node controlling local speaker volume.
// @param peers - Live map of connection IDs to peer records.
// @param nameOf - Function returning a display name for a peer record.
// @param microphone - Function returning the current local microphone track, if
//   any.
// =================================================================================
export function monitorVoice(listeners, context, output, peers, nameOf, microphone) {
  const panel = listeners.querySelector('#voice-diagnostics')
  const readings = panel.querySelector('#voice-readings')
  const rows = new Map()
  let timer

  // Refresh meters, remove departed peers and request network statistics at most
  // once per second per connection.
  function update() {
    const track = microphone()
    const mic = rows.get(null)
    sample(mic, context, track)
    show(mic.info, [track?.label, 'Speaker ' + (output.gain.value ? 'on' : 'muted') +
      ' · Audio ' + context.state].filter(Boolean).join('\n'))
    for (const [peer, row] of rows) {
      if (peer && peers.get(peer.id) !== peer) {
        row.source?.disconnect()
        row.el.remove()
        rows.delete(peer)
      }
    }
    for (const peer of peers.values()) {
      if (!rows.has(peer)) rows.set(peer, card(readings))
      const row = rows.get(peer)
      const pc = peer.pc
      show(row.name, nameOf(peer) + (peer.mic ? '' : ' (muted)'))
      sample(row, context, peer.source?.mediaStream.getAudioTracks()[0])
      if (pc && !row.busy && performance.now() >= row.next) {
        row.busy = true
        row.next = performance.now() + 1000
        pc.getStats().then(

          // Save the latest connection summary for the next display update.
          report => {
            row.stats = describeStats(report)
          }
        ).catch(

          // Show that the browser could not provide statistics for this connection.
          () => {
            row.stats = 'Statistics unavailable'
          }
        ).finally(

          // Allow another request once this one has settled.
          () => { row.busy = false }
        )
      }
      const sending = track && peer.sender?.track === track
      show(row.info, (pc?.connectionState ?? 'waiting') + ' · Your mic ' +
        (sending ? 'attached' : 'detached') + '\n' + describeConnection(peer) + '\n' +
        (row.stats ?? 'Waiting for statistics…'))
    }
  }

  // Stop sampling and release all meter connections and display rows.
  function clear() {
    clearInterval(timer)
    for (const row of rows.values()) row.source?.disconnect()
    rows.clear()
    readings.replaceChildren()
  }

  // Start sampling only when the page and both enclosing panels are visible.
  function toggle() {
    clear()
    if (!listeners.open || !panel.open || document.hidden) return
    const mic = card(readings)
    mic.name.textContent = 'Your microphone'
    rows.set(null, mic)
    update()
    timer = setInterval(update, 100)
  }

  listeners.addEventListener('toggle', toggle)
  panel.addEventListener('toggle', toggle)
  document.addEventListener('visibilitychange', toggle)

  // Remove the event listeners, disconnect the meters and close diagnostics.
  return () => {
    listeners.removeEventListener('toggle', toggle)
    panel.removeEventListener('toggle', toggle)
    document.removeEventListener('visibilitychange', toggle)
    clear()
    panel.open = false
  }
}
