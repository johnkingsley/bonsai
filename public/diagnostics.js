// Read the selected transport, not unused TURN candidates gathered during setup.
export function describeStats(report) {
  const entries = [...report.values()]
  const transport = entries.find(s => s.type === 'transport' && s.selectedCandidatePairId)
  const pair = report.get(transport?.selectedCandidatePairId) ??
    entries.find(s => s.type === 'candidate-pair' && (s.selected || (s.nominated && s.state === 'succeeded')))
  const local = report.get(pair?.localCandidateId)
  const remote = report.get(pair?.remoteCandidateId)
  const relay = local?.candidateType === 'relay' || remote?.candidateType === 'relay'
  const route = relay ? 'TURN relay' : local && remote ? 'Direct' : 'Route unknown'
  // Bonsai negotiates one audio transceiver per peer.
  const audio = type => entries.find(s => s.type === type && (s.kind ?? s.mediaType) === 'audio')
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

function card(parent) {
  const el = document.createElement('section')
  el.innerHTML = '<strong><span></span><output aria-live="off"></output></strong><meter min="-60" max="0"></meter><div></div>'
  const [name, level, meter, info] = el.querySelectorAll('span, output, meter, div')
  parent.append(el)
  return { el, name, level, meter, info, next: 0 }
}

function show(element, text) {
  if (element.textContent !== text) element.textContent = text
}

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

export function monitorVoice(listeners, context, output, peers, nameOf, microphone) {
  const panel = listeners.querySelector('#voice-diagnostics')
  const readings = panel.querySelector('#voice-readings')
  const rows = new Map()
  let timer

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
        pc.getStats().then(report => {
          row.stats = describeStats(report)
        }).catch(() => {
          row.stats = 'Statistics unavailable'
        }).finally(() => { row.busy = false })
      }
      const sending = track && peer.sender?.track === track
      show(row.info, (pc?.connectionState ?? 'waiting') + ' · Your mic ' +
        (sending ? 'attached' : 'detached') + '\n' + (row.stats ?? 'Waiting for statistics…'))
    }
  }

  function clear() {
    clearInterval(timer)
    for (const row of rows.values()) row.source?.disconnect()
    rows.clear()
    readings.replaceChildren()
  }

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
  return () => {
    listeners.removeEventListener('toggle', toggle)
    panel.removeEventListener('toggle', toggle)
    document.removeEventListener('visibilitychange', toggle)
    clear()
    panel.open = false
  }
}
