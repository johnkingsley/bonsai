import { monitorVoice } from './diagnostics.js'

const bar = document.querySelector('#voice')
const listeners = document.querySelector('#listeners')
document.addEventListener('click', (event) => {
  if (!event.composedPath().includes(bar)) listeners.open = false
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') listeners.open = false
})
const status = document.querySelector('#voice-status')
const join = document.querySelector('#join-audio')
const mic = document.querySelector('#mic')
const sound = document.querySelector('#sound')
const leave = document.querySelector('#leave-audio')
let current

function toggle(button, on, label, path) {
  if (button.getAttribute('aria-pressed') === String(on)) return
  button.setAttribute('aria-pressed', on)
  button.title = (on ? 'Mute ' : 'Unmute ') + label.toLowerCase()
  button.innerHTML = `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24">
    <path d="${path}"/>${on ? '' : '<path d="M3 3L21 21"/>'}</svg>`
}

export function setupVoice(room, api, toast) {
  if (room.me < 0 && !room.host) {
    current?.stop()
    bar.hidden = !room.game
    join.hidden = true
    return
  }
  if (current) {
    current.update(room)
    return
  }
  bar.hidden = false
  join.hidden = false
  listeners.open = false
  listeners.hidden = mic.hidden = sound.hidden = leave.hidden = true
  if (!window.RTCPeerConnection || !window.AudioContext || !window.AbortSignal?.timeout) {
    join.disabled = true
    join.title = 'Voice chat unavailable in this browser'
    return
  }
  join.onclick = () => {
    try {
      start(room, api, toast)
    } catch {
      toast('Could not start audio. Check your browser settings.')
    }
  }
}

function start(room, api, toast) {
  const context = new AudioContext()
  const output = context.createGain()
  output.connect(context.destination)
  const peers = new Map()
  const pending = []
  let id, iceServers, turnExpires, track, timer, stopped = false
  let lastSuccess = Date.now()
  const nameOf = peer => room.players[peer.seat] ?? (peer.seat === -1 ? 'Host' : 'Player')
  const stopMonitor = monitorVoice(listeners, context, output, peers, nameOf, () => track)
  current = { stop, update(next) { room = next } }
  join.hidden = true
  listeners.hidden = mic.hidden = sound.hidden = leave.hidden = false
  leave.onclick = () => stop()
  window.addEventListener('pagehide', stop)
  context.resume().catch(() => toast('Tap the speaker to hear voice chat.'))

  function render() {
    if (stopped) return
    toggle(mic, !!track, 'Microphone', 'M9 5a3 3 0 016 0v6a3 3 0 01-6 0zM5 10v1a7 7 0 0014 0v-1M12 18v4M9 22h6')
    toggle(sound, !!output.gain.value, 'Voice chat playback', 'M3 9h4l5-4v14l-5-4H3zM16 8q4 4 0 8M19 5q7 7 0 14')
    const labels = []
    for (const peer of peers.values()) {
      const state = peer.pc?.connectionState
      const name = nameOf(peer)
      labels.push(name + (state === 'connected' ? peer.mic ? '' : ' (muted)' :
        state === 'failed' ? ' (retrying)' : ' (connecting)'))
    }
    const message = !id ? 'Joining audio…' : labels.join(' · ') || 'Waiting for others to join audio'
    if (status.textContent !== message) status.textContent = message
  }

  function close(peer) {
    if (peer.player) peer.player.srcObject = null
    peer.source?.disconnect()
    peer.pc?.close()
    if (peers.get(peer.id) === peer) peers.delete(peer.id)
  }

  function stop() {
    if (stopped) return
    stopped = true
    window.removeEventListener('pagehide', stop)
    stopMonitor()
    clearTimeout(timer)
    track?.stop()
    for (const peer of peers.values()) close(peer)
    context.close()
    if (id) api('voice', { id, leave: true }).catch(() => {})
    current = null
    setupVoice(room, api, toast)
  }

  sound.onclick = () => {
    context.resume().catch(() => toast('Playback unavailable.'))
    output.gain.value = output.gain.value ? 0 : 1
    render()
  }

  function setTrack(next) {
    track?.stop()
    track = next
    render()
    for (const peer of peers.values()) {
      if (peer.sender) peer.sender.replaceTrack(track || null).catch(() => close(peer))
    }
  }

  mic.onclick = async () => {
    if (track) return setTrack(null)
    if (!navigator.mediaDevices?.getUserMedia) return toast('Microphone access requires HTTPS or localhost.')
    mic.disabled = true
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      })
      const next = stream.getAudioTracks()[0]
      if (stopped) return next.stop()
      next.onended = () => {
        if (track === next) setTrack(null)
      }
      setTrack(next)
    } catch {
      if (!stopped) toast('Could not access your microphone. Check permissions and try again.')
    } finally {
      if (!stopped) mic.disabled = false
    }
  }

  // The lower seat offers. Negotiate audio in both directions once so muting
  // and releasing the microphone never requires a new offer.
  async function connect(peer, offer) {
    const pc = peer.pc = new RTCPeerConnection({ iceServers })
    peer.started = Date.now()
    peer.round = offer?.round ?? crypto.getRandomValues(new Uint32Array(4)).join('-')
    pc.onconnectionstatechange = render
    pc.ontrack = ({ track }) => {
      if (pc.signalingState === 'closed' || track.kind !== 'audio') return
      const stream = new MediaStream([track])
      // Chromium needs a media element to start decoding incoming WebRTC
      // audio. Keep it silent so the Web Audio mixer is the only audible path.
      peer.player = new Audio()
      peer.player.muted = true
      peer.player.srcObject = stream
      peer.player.autoplay = true
      peer.source = context.createMediaStreamSource(stream)
      peer.source.connect(output)
    }
    if (offer) await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp })
    const audio = offer ? pc.getTransceivers()[0] : pc.addTransceiver('audio')
    audio.direction = 'sendrecv'
    peer.sender = audio.sender
    if (track) await peer.sender.replaceTrack(track)
    await pc.setLocalDescription(offer ? await pc.createAnswer() : await pc.createOffer())
    // Send a single description including ICE candidates. Bound the wait
    // when a network blocks the configured STUN server.
    if (pc.iceGatheringState !== 'complete') {
      await new Promise((resolve) => {
        const timeout = setTimeout(resolve, 3500)
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === 'complete') {
            clearTimeout(timeout)
            resolve()
          }
        }
      })
    }
    if (peers.get(peer.id) === peer) {
      pending.push({ to: peer.id, round: peer.round, sdp: pc.localDescription.sdp })
    }
  }

  async function sync(remote) {
    const { signal, seat } = remote
    let peer = peers.get(remote.id)
    const initiator = room.me < seat
    if (peer?.pc && (initiator
      ? peer.pc.connectionState === 'failed' ||
        (peer.pc.connectionState !== 'connected' && Date.now() - peer.started > 20000)
      : signal && signal.round !== peer.round)) {
      close(peer)
      peer = null
    }
    if (!peer) {
      peer = { id: remote.id, seat, mic: remote.mic }
      peers.set(peer.id, peer)
    }
    peer.mic = remote.mic
    try {
      if (!peer.pc && (initiator || signal)) await connect(peer, initiator ? null : signal)
      else if (initiator && signal?.round === peer.round && peer.pc.signalingState === 'have-local-offer')
        await peer.pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp })
    } catch {
      close(peer)
    }
  }

  async function poll() {
    try {
      const signal = pending[0]
      const result = await api('voice', { join: !id, id, turnExpires, mic: !!track, signal }, AbortSignal.timeout(8000))
      if (stopped) {
        if (!id && result.id) api('voice', { id: result.id, leave: true }).catch(() => {})
        return
      }
      if (result.ended) {
        toast('Audio session ended. Join audio again to reconnect.')
        return stop()
      }
      lastSuccess = Date.now()
      if (signal) pending.shift()
      id = result.id
      if (result.iceServers) {
        iceServers = result.iceServers
        turnExpires = result.turnExpires
        for (const peer of peers.values()) {
          try {
            peer.pc?.setConfiguration({ iceServers })
          } catch {
            close(peer)
          }
        }
      }
      for (const peer of peers.values()) {
        if (!result.peers.some((p) => p.id === peer.id)) close(peer)
      }
      await Promise.all(result.peers.map(sync))
      render()
    } catch {
      if (stopped) return
      if (Date.now() - lastSuccess > 15000) {
        toast('Lost audio connection. Join audio to retry.')
        return stop()
      }
      status.textContent = 'Reconnecting audio…'
    }
    if (!stopped) timer = setTimeout(poll, pending.length ? 150 : 1200)
  }
  mic.disabled = false
  render()
  poll()
}
