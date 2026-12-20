// =================================================================================
// Connect Bonsai participants through WebRTC audio. The server exchanges
// connection details while this tab manages the microphone and playback.
// =================================================================================

import { failureReason, hasRelay, iceConfig, nextMode, receive, retryDelay } from './ice.js'
import { monitorVoice } from './diagnostics.js'

const bar = document.querySelector('#voice')
const settings = document.querySelector('#audio-settings')
const chat = document.querySelector('#voice-chat')
const participants = document.querySelector('#participants')
const participantCount = document.querySelector('#participant-count')
const micSwitch = document.querySelector('#mic-switch')
const micLabel = document.querySelector('#mic-label')

// =================================================================================
// Close the audio panel and return keyboard focus to its header control.
// =================================================================================
function dismissAudio() {
  settings.open = false
  settings.querySelector('summary').focus()
}

document.querySelector('#close-audio').onclick = dismissAudio
document.addEventListener('click',

  // Leave focus on the clicked control when dismissing the panel from outside.
  (event) => {
    if (!event.composedPath().includes(settings)) settings.open = false
  }
)
document.addEventListener('keydown',

  // Dismiss the settings panel without leaving voice chat.
  (event) => {
    if (settings.open && event.key === 'Escape') dismissAudio()
  }
)
const status = document.querySelector('#voice-status')
const join = document.querySelector('#join-audio')
const mic = document.querySelector('#mic')
const sound = document.querySelector('#sound')
const leave = document.querySelector('#leave-audio')
let current

// =================================================================================
// Read a room member's speech level without sending samples to the game server.
//
// @param name - Unique room display name shown beside an avatar.
// =================================================================================
export function voiceLevel(name) {
  return current?.level(name) ?? 0
}

// =================================================================================
// Tap an existing call source without routing the local mic to the speakers.
//
// @param context - Active voice AudioContext.
// @param source - Media stream source for one incoming or outgoing track.
// =================================================================================
function meter(context, source) {
  const analyser = context.createAnalyser()
  analyser.fftSize = 1024
  const samples = new Float32Array(analyser.fftSize)
  source.connect(analyser)
  let volume = 0

  // Smooth the signal and discard quiet background noise.
  return () => {
    analyser.getFloatTimeDomainData(samples)
    let sum = 0
    for (const value of samples) sum += value * value
    const target = Math.min(1, Math.max(0, Math.sqrt(sum / samples.length) - .009) * 12)
    volume += (target - volume) * (target > volume ? .48 : .24)
    return volume
  }
}

// =================================================================================
// Update voice controls as room membership changes and offer audio only in
// browsers with the required features.
//
// @param room - Latest room view with the local participant's membership status.
// @param api - Function for sending voice requests to the server.
// @param toast - Function for showing a temporary message to the user.
// =================================================================================
export function setupVoice(room, api, toast) {
  if (!room.joined) {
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
  participants.open = false
  chat.hidden = mic.hidden = true
  if (!window.RTCPeerConnection || !window.AudioContext || !window.AbortSignal?.timeout) {
    join.disabled = true
    join.title = 'Voice chat unavailable in this browser'
    return
  }

  // Start audio during the join click and explain any startup failure.
  join.onclick = () => {
    try {
      start(room, api, toast)
    } catch {
      toast('Could not start audio. Check your browser settings.')
    }
  }
}

// =================================================================================
// Create the call's audio mixer, peer connections and controls, then begin
// exchanging connection details with the server.
//
// @param room - Room snapshot for the participant joining audio.
// @param api - Function for exchanging voice signals with the server.
// @param toast - Function for showing microphone or connection errors.
// =================================================================================
function start(room, api, toast) {
  const context = new AudioContext()
  const output = context.createGain()
  output.connect(context.destination)
  const peers = new Map()
  const pending = new Map()
  let id, iceServers, turnExpires, track, timer, stopped = false
  let lastSuccess = Date.now()

  // Use the participant's current display name in status and diagnostics.
  const nameOf = peer => peer.name
  const stopMonitor = monitorVoice(settings, context, output, peers, nameOf,

    // Supply the current microphone track even if the user switched it mid-call.
    () => track
  )
  let micSource, micLevel
  current = {
    stop,

    // Resolve names against the current room so seat swaps keep the correct voice.
    level(name) {
      if (name === room.selfName) return micLevel?.() ?? 0
      for (const peer of peers.values()) {
        if (peer.name === name && peer.mic) return peer.level?.() ?? 0
      }
      return 0
    },

    // Keep the call's room reference current across game updates.
    update(next) { room = next }
  }
  join.hidden = true
  chat.hidden = mic.hidden = false


  // End this tab’s participation and return focus to the join button.
  leave.onclick = () => {
    stop()
    settings.open = false
    join.focus()
  }
  window.addEventListener('pagehide', stop)
  context.resume().catch(

    // Suggest restarting playback when the browser blocks initial playback.
    () => toast('Open Audio and toggle “Hear other players” to resume playback.')
  )

  // Show who is connected, who is muted and whether the call is still joining.
  function render() {
    if (stopped) return
    const label = track ? 'Mic on' : 'Mic muted'
    if (micLabel.textContent !== label) micLabel.textContent = label
    mic.setAttribute('aria-pressed', String(!!track))
    mic.title = track ? 'Mute microphone' : 'Unmute microphone'
    micSwitch.setAttribute('aria-checked', String(!!track))
    sound.setAttribute('aria-checked', String(!!output.gain.value))
    participantCount.textContent = id ? '(' + (peers.size + 1) + ')' : ''
    const labels = [track ? 'You' : 'You (muted)']
    for (const peer of peers.values()) {
      const state = peer.pc?.connectionState
      const name = nameOf(peer)
      labels.push(name + (state === 'connected' ? peer.mic ? '' : ' (muted)' :
        state === 'failed' || peer.retryAt || (!peer.pc && peer.previous) ? ' (retrying)' : ' (connecting)'))
    }
    const message = !id ? 'Joining audio…' : labels.join(' · ')
    if (status.textContent !== message) status.textContent = message
  }

  // Disconnect one participant's audio and release the corresponding WebRTC
  // connection.
  function close(peer) {
    if (peer.player) peer.player.srcObject = null
    peer.source?.disconnect()
    peer.pc?.close()
    if (peers.get(peer.id) === peer) {
      peers.delete(peer.id)
      pending.delete(peer.id)
    }
  }

  // End polling, release local and remote media and notify the room of departure.
  function stop() {
    if (stopped) return
    stopped = true
    window.removeEventListener('pagehide', stop)
    stopMonitor()
    clearTimeout(timer)
    track?.stop()
    for (const peer of peers.values()) close(peer)
    context.close()
    if (id) api('voice', { id, leave: true }).catch(

      // Allow local cleanup to finish even if the server misses the leave request.
      () => {}
    )
    current = null
    setupVoice(room, api, toast)
  }

  // Change the output volume without altering the outgoing microphone.
  sound.onclick = () => {
    context.resume().catch(

      // Report that the browser could not resume audio output.
      () => toast('Playback unavailable.')
    )
    output.gain.value = output.gain.value ? 0 : 1
    render()
  }

  // Attach or remove the microphone on existing connections without renegotiating.
  function setTrack(next) {
    track?.stop()
    track = next
    micSource?.disconnect()
    micSource = next && context.createMediaStreamSource(new MediaStream([next]))
    micLevel = micSource && meter(context, micSource)
    render()
    for (const peer of peers.values()) {
      if (peer.sender) peer.sender.replaceTrack(track || null).catch(

        // Drop a connection that cannot switch tracks so polling can recreate it.
        () => close(peer)
      )
    }
  }

  // Release the live mic or request permission to start a new audio track.
  mic.onclick = micSwitch.onclick = async () => {
    if (track) return setTrack(null)
    if (!navigator.mediaDevices?.getUserMedia) return toast('Microphone access requires HTTPS or localhost.')
    mic.disabled = micSwitch.disabled = true
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      })
      const next = stream.getAudioTracks()[0]
      if (stopped) return next.stop()

      // Clear the microphone when the device stops supplying audio.
      next.onended = () => {
        if (track === next) setTrack(null)
      }
      setTrack(next)
    } catch {
      if (!stopped) toast('Could not access your microphone. Check permissions and try again.')
    } finally {
      if (!stopped) mic.disabled = micSwitch.disabled = false
    }
  }

  // Replace the unsent snapshot for this peer. Each poll may skip earlier
  // snapshots, so include the description and every candidate for this round.
  function publish(peer) {
    if (!peer.sdp || peers.get(peer.id) !== peer) return
    pending.set(peer.id, {
      to: peer.id, round: peer.round, sdp: peer.sdp, candidates: [...peer.local],
      mode: peer.mode, quota: !!peer.quota, relay: peer.mode !== 'udp', failed: !!peer.failed, complete: peer.complete,
    })
    // Wake an idle poll without starting a second request during an active poll.
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = setTimeout(poll, 100)
    }
  }

  // The peer with the lower connection ID sends the offer and chooses the
  // retry policy. Both ends use the same policy for the entire round.
  async function connect(peer, offer) {
    const config = iceConfig(iceServers, peer.mode)
    peer.hasUdp = hasRelay(config.iceServers)
    const pc = peer.pc = new RTCPeerConnection(config)
    peer.started = Date.now()
    peer.round = offer?.round ?? crypto.getRandomValues(new Uint32Array(4)).join('-')
    peer.local = new Set()
    peer.remote = new Set()
    peer.complete = false
    pc.onconnectionstatechange = render

    // Send late routes as they arrive, including TURN allocations. Bonsai
    // negotiates a single audio section, so all candidates use index zero.
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate?.candidate) peer.complete = true
      else {
        const line = candidate.candidate
        if (peer.local.has(line)) return
        // Leave space for the request envelope within the server's 8 KiB limit.
        if (peer.local.size >= 64 || line.length > 1024 ||
            new TextEncoder().encode(JSON.stringify([peer.sdp, ...peer.local, line])).length > 7000) {
          peer.issue = 'Too many network routes to send'
          return
        }
        peer.local.add(line)
      }
      publish(peer)
    }

    // Record only the service and error code. Browser error text and URLs
    // can contain network addresses or credentials.
    pc.onicecandidateerror = event => {
      const service = /^turns?:/i.test(event.url) ? 'TURN' : 'ICE'
      if (event.errorCode === 486) {
        peer.quota = true
        publish(peer)
      } else if (event.errorCode === 701) {
        peer.issue = service + ' endpoint unreachable (701)'
      } else {
        peer.issue = service + ' server error ' + event.errorCode
      }
    }

    // Route an incoming audio track through the shared speaker control.
    pc.ontrack = ({ track }) => {
      if (pc.signalingState === 'closed' || track.kind !== 'audio') return
      const stream = new MediaStream([track])
      // Chromium needs a media element to start decoding incoming WebRTC
      // audio. Keep it silent so the Web Audio mixer is the only audible path.
      peer.player = new Audio()
      peer.player.muted = true
      peer.player.srcObject = stream
      peer.player.autoplay = true
      peer.source?.disconnect()
      peer.source = context.createMediaStreamSource(stream)
      peer.source.connect(output)
      peer.level = meter(context, peer.source)
    }
    if (offer) await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp })
    const audio = offer ? pc.getTransceivers()[0] : pc.addTransceiver('audio')
    audio.direction = 'sendrecv'
    peer.sender = audio.sender
    if (track) await peer.sender.replaceTrack(track)
    const description = offer ? await pc.createAnswer() : await pc.createOffer()
    peer.sdp = description.sdp
    await pc.setLocalDescription(description)
    publish(peer)
  }

  // Release failed allocations before waiting. Only the offerer starts a new
  // round. Tell the other browser to release its end of the old round too.
  function pause(peer, reason, initiator, quota) {
    const failures = (peer.failures ?? 0) + 1
    const previous = [reason, quota ? 'TURN allocation quota exceeded (486)' : peer.issue].filter(Boolean).join(' · ')
    const waiting = {
      id: peer.id, name: peer.name, mic: peer.mic, round: peer.round, previous, failures,
      mode: nextMode(iceServers, peer.mode),
      retryAt: initiator ? Date.now() + retryDelay(failures, quota) : undefined,
    }
    peer.failed = true
    publish(peer)
    const finalSignal = pending.get(peer.id)
    close(peer)
    if (finalSignal) pending.set(peer.id, finalSignal)
    peers.set(peer.id, waiting)
  }

  // Advance a single pair through direct and UDP routes, then TCP and TLS.
  // A waiting answerer must ignore repeated polls carrying the old offer.
  async function sync(remote) {
    const { signal } = remote
    const initiator = id < remote.id
    let peer = peers.get(remote.id)
    if (!initiator && signal && peer?.round && signal.round !== peer.round) {
      const previous = peer.previous && !peer.pc ? peer.previous : 'Other participant restarted'
      close(peer)
      peer = { id: remote.id, previous }
      peers.set(peer.id, peer)
    }
    if (!peer) {
      peer = { id: remote.id, mode: 'udp' }
      peers.set(peer.id, peer)
    }
    peer.name = remote.name
    peer.mic = remote.mic
    if (peer.pc) {
      const reason = failureReason(peer, signal, Date.now())
      if (reason) {
        pause(peer, reason, initiator, peer.quota || (signal?.round === peer.round && signal.quota))
        return
      }
    } else if (initiator) {
      if (Date.now() < peer.retryAt) return
      peer.retryAt = undefined
    } else {
      if (!signal || signal.failed || signal.round === peer.round) return
      peer.mode = signal.mode ?? (signal.relay ? nextMode(iceServers, 'udp') : 'udp')
    }
    try {
      if (!peer.pc) {
        await connect(peer, initiator ? null : signal)
      } else if (initiator && signal?.round === peer.round && peer.pc.signalingState === 'have-local-offer') {
        await peer.pc.setRemoteDescription({ type: 'answer', sdp: signal.sdp })
      }
      await receive(peer, signal)
    } catch {
      if (peers.get(peer.id) === peer) pause(peer, 'Audio negotiation failed', initiator, peer.quota)
    }
  }

  // Exchange pending signals, refresh relay credentials and reconcile the peer
  // list. Retry briefly before giving up on a lost connection.
  async function poll() {
    try {
      timer = undefined
      const signal = pending.values().next().value
      const result = await api('voice', { join: !id, id, turnExpires, mic: !!track, signal }, AbortSignal.timeout(8000))
      if (stopped) {
        if (!id && result.id) api('voice', { id: result.id, leave: true }).catch(

          // Ignore a failed cleanup request if the user left while joining.
          () => {}
        )
        return
      }
      if (result.ended) {
        toast('Audio session ended. Join voice chat again to reconnect.')
        return stop()
      }
      lastSuccess = Date.now()
      if (signal && pending.get(signal.to) === signal) pending.delete(signal.to)
      id = result.id
      if (result.iceServers) {
        iceServers = result.iceServers
        turnExpires = result.turnExpires
        for (const peer of peers.values()) {
          try {
            peer.pc?.setConfiguration(iceConfig(iceServers, peer.mode))
          } catch {
            close(peer)
          }
        }
      }
      for (const peer of peers.values()) {
        if (!result.peers.some(

          // Check whether this connection still appears in the server's participant list.
          (p) => p.id === peer.id
        )) close(peer)
      }
      await Promise.all(result.peers.map(sync))
      render()
    } catch {
      if (stopped) return
      if (Date.now() - lastSuccess > 15000) {
        toast('Lost audio connection. Join voice chat to retry.')
        return stop()
      }
      status.textContent = 'Reconnecting audio…'
    }
    if (!stopped) timer = setTimeout(poll, pending.size ? 100 : 1200)
  }
  mic.disabled = micSwitch.disabled = false
  render()
  poll()
}
