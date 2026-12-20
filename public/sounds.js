// =================================================================================
// Load Bonsai's recorded counts and effects, play them alongside pawn movements
// and manage the player's sound preferences.
// =================================================================================

import {
  captureClips, countDuration, chimeDuration, gateStart, bellStart, bellDuration, fireworksDuration, danceDuration,
} from './timing.js'

export { captureClips, fireworksDuration }

const button = document.querySelector('#game-sound')
const counting = document.querySelector('#counting')
const active = new Set()
let context, music, counts, effects, captures, effectsMuted = false, countMuted = false
try {
  // Keep both channels silent for players who used the old master mute.
  const legacyMute = localStorage.getItem('bonsai.gameMuted') === 'true'
  effectsMuted = (localStorage.getItem('bonsai.effectsMuted') ?? String(legacyMute)) === 'true'
  countMuted = (localStorage.getItem('bonsai.countingMuted') ??
    String(legacyMute || localStorage.getItem('bonsai.countMuted') === 'true')) === 'true'
} catch {
  // Storage can be disabled in private browsing.
}

// =================================================================================
// Stop active sounds, optionally limiting the interruption to a single buffer.
//
// @param buffer - Optional audio buffer to stop. Omit to stop all active game
//   sounds.
// =================================================================================
function silence(buffer) {
  for (const source of active) {
    if (buffer && source.buffer !== buffer) continue
    source.stop()
    source.onended()
  }
}

// =================================================================================
// Store a mute preference when browser storage is available.
//
// @param key - Browser storage key for the chosen sound setting.
// @param value - Boolean mute preference to store.
// =================================================================================
function remember(key, value) {
  try {
    localStorage.setItem(key, String(value))
  } catch {
    // The toggles still work for this page.
  }
}

// =================================================================================
// Reflect both mute settings in the buttons and their accessible labels.
// =================================================================================
function render() {
  if (button.disabled) return
  button.setAttribute('aria-checked', String(!effectsMuted))
  counting.setAttribute('aria-checked', String(!countMuted))
}

// =================================================================================
// Try to resume suspended playback when game sound is enabled.
// =================================================================================
function unlock() {
  if ((!effectsMuted || !countMuted) && context && context.state !== 'running') context.resume().catch(

    // Leave playback suspended so a later user gesture can try again.
    () => {}
  )
}

// =================================================================================
// Start the audio context synchronously during the click that opens the game.
// Fetch and decode in parallel with the request for the table.
// =================================================================================
export async function prepareSounds() {
  if (effectsMuted && countMuted) return
  if (context) return unlock()
  try {
    context = new AudioContext()

    // Interrupted audio cannot finish until resumed. Drop those cues rather than
    // holding a turn indefinitely or replaying stale counts after resuming.
    context.onstatechange = () => {
      if (context.state !== 'running') silence()
    }
    unlock()

    // Fetch a recording and decode its audio for reuse throughout the game.
    async function load(path) {
      const response = await fetch(path)
      if (!response.ok) throw Error()
      return context.decodeAudioData(await response.arrayBuffer())
    }
    const musicLoad = load('/home-dance.wav').catch(

      // Keep the visual dance available if music cannot load.
      () => null
    )
    const captureLoad = load('/captures.wav').catch(

      // Keep the original chime available if the extra recording fails to load.
      () => null
    )
    const buffers = await Promise.all([load('/counts.wav'), load('/moves.wav')])
    counts = buffers[0]
    effects = buffers[1]
    captures = await captureLoad
    music = await musicLoad
  } catch {
    for (const control of [button, counting]) {
      control.disabled = true
      control.title = 'Game sounds unavailable'
      control.setAttribute('aria-checked', 'false')
    }
  }
}

// =================================================================================
// Show the game sound controls once and install handlers for playback and mute
// settings.
// =================================================================================
export function setupSounds() {
  if (!button.hidden) return
  button.hidden = counting.hidden = false
  render()
  prepareSounds()
  // Browsers may suspend playback until a user gesture, including after a
  // background tab returns. Never replay missed steps when audio resumes.
  document.addEventListener('click', unlock, true)
  document.addEventListener('keydown', unlock, true)
  document.addEventListener('visibilitychange',

    // Stop playing when the page becomes hidden.
    () => {
      if (document.hidden) silence()
    }
  )

  // Toggle sound effects and persist the new setting.
  button.onclick = () => {
    effectsMuted = !effectsMuted
    if (effectsMuted) {
      if (effects) silence(effects)
      if (captures) silence(captures)
      if (music) silence(music)
    } else prepareSounds()
    render()
    remember('bonsai.effectsMuted', effectsMuted)
  }

  // Toggle spoken counts independently and stop any count still playing.
  counting.onclick = () => {
    countMuted = !countMuted
    if (countMuted) silence(counts)
    else prepareSounds()
    render()
    remember('bonsai.countingMuted', countMuted)
  }
}

// =================================================================================
// Schedule a recording slice and return its start time on the audio clock.
//
// @param buffer - Decoded recording containing the clip.
// @param offset - Seconds from the beginning of the recording.
// @param duration - Length of the clip in seconds.
// @param kind - A bell or home count may overlap the other. Default regular clips wait.
// =================================================================================
function play(buffer, offset, duration, kind = 'regular') {
  const source = context.createBufferSource()
  source.buffer = buffer
  source.connect(context.destination)

  source.finished = new Promise(

    // Release replay on normal completion or cancellation, even for a queued clip.
    (resolve) => {

      // A later ended event is harmless if mute already released the wait.
      source.onended = () => {
        active.delete(source)
        resolve()
      }
    }
  )
  source.kind = kind
  let start = context.currentTime
  for (const queued of active) {
    if (kind === 'homeCount' && queued.kind === 'bell') continue
    if (kind === 'bell' && queued.kind === 'homeCount') continue
    start = Math.max(start, queued.ends)
  }
  source.ends = start + duration
  active.add(source)
  source.start(start, offset, duration)
  return start
}

// =================================================================================
// Wait for game audio without blocking on the separate voice chat context.
//
// @param allowBell - True only between consecutive home hops of the entering
//   pawn. Defaults to false so all other movements wait for every cue.
// =================================================================================
export async function waitForSounds(allowBell = false) {
  while (active.size) {
    const pending = []
    for (const source of active) {
      if (!allowBell || source.kind !== 'bell') pending.push(source.finished)
    }
    if (!pending.length) return
    await Promise.all(pending)
  }
}

// =================================================================================
// Play each count on landing. The first home landing also starts the bell.
//
// @param hop - Replay hop with a pawn ID, destination and any swap or capture.
// @param index - Zero-based hop number across the whole card, including split
//   sevens.
// =================================================================================
export function soundMove(hop, index) {
  if (!effects || context.state !== 'running' || document.hidden) return
  if (hop.swap != null || hop.to < 0) {
    if (effectsMuted) return
    if (hop.swap != null) return play(effects, 0, chimeDuration)
    if (hop.to === -1) play(effects, gateStart, bellStart - gateStart)
    return
  }
  if (!countMuted) play(counts, index * countDuration, countDuration, hop.to >= 68 ? 'homeCount' : 'regular')
  if (!effectsMuted && hop.to === 68) play(effects, bellStart, bellDuration, 'bell')
}

// =================================================================================
// Play the capture effect when the captured pawn reaches its nest. The replay
// waits for the spoken number before starting that return flight.
// =================================================================================
export function soundCapture() {
  if (effectsMuted || !effects || context.state !== 'running' || document.hidden) return
  if (!captures) return play(effects, chimeDuration, chimeDuration)
  const clip = captureClips[Math.floor(Math.random() * captureClips.length)]
  play(captures, clip.start, clip.end - clip.start)
}

// =================================================================================
// Run the visual clock from the same timeline as the recording. Muting
// game sounds still allows players to see the celebration.
// =================================================================================
export function startFireworks() {
  if (effectsMuted || !effects || context.state !== 'running') {
    const start = performance.now()

    // Measure elapsed seconds with the browser clock during silent playback.
    return () => (performance.now() - start) / 1000
  }
  const start = play(effects, effects.duration - fireworksDuration, fireworksDuration)

  // Read elapsed seconds directly from the audio timeline.
  return () => Math.max(0, context.currentTime - start)
}

// =================================================================================
// Queue the five-second home clip after every regular cue for the play.
// Return the matching visual start in browser milliseconds, even when muted.
// =================================================================================
export function homeDance() {
  const now = performance.now()
  if (!context || context.state !== 'running' || document.hidden) return now
  let start = context.currentTime
  if (music && !effectsMuted) start = play(music, 0, danceDuration)
  else for (const queued of active) start = Math.max(start, queued.ends)
  return now + (start - context.currentTime) * 1000
}
