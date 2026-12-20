// =================================================================================
// Load Bonsai's recorded counts and effects, play them alongside pawn movements
// and manage the player's sound preferences.
// =================================================================================

// counts.wav keeps all 13 numbers at their original speaking speed.
// moves.wav starts with the swap and capture chimes, each 400 ms long.

const countDuration = 0.56
const chimeDuration = 0.4
const gateStart = 2 * chimeDuration
const bellStart = gateStart + 4.34
const winStart = bellStart + 2.3695
export const fireworksDuration = 6
const button = document.querySelector('#game-sound')
const counting = document.querySelector('#counting')
const active = new Set()
let context, counts, effects, effectsMuted = false, countMuted = false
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
    active.delete(source)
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
    unlock()

    // Fetch a recording and decode its audio for reuse throughout the game.
    async function load(path) {
      const response = await fetch(path)
      if (!response.ok) throw Error()
      return context.decodeAudioData(await response.arrayBuffer())
    }
    const buffers = await Promise.all([load('/counts.wav'), load('/moves.wav')])
    counts = buffers[0]
    effects = buffers[1]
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
    if (effectsMuted) silence(effects)
    else prepareSounds()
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
// Schedule a slice of a recording. Offset, duration and delay are in seconds.
//
// @param buffer - Decoded recording containing the clip.
// @param offset - Seconds from the beginning of the recording.
// @param duration - Length of the clip in seconds.
// @param delay - Seconds to wait before playback, defaulting to zero.
// =================================================================================
function play(buffer, offset, duration, delay = 0) {
  const source = context.createBufferSource()
  source.buffer = buffer
  source.connect(context.destination)

  // Release the source from the active set when playback finishes.
  source.onended = () => active.delete(source)
  active.add(source)
  source.start(context.currentTime + delay, offset, duration)
}

// =================================================================================
// Play the cues for a single hop using the updated pawn positions to distinguish
// entering home from completing a color.
//
// @param hop - Replay hop with a pawn ID, destination and any swap or capture.
// @param index - Zero-based hop number across the whole card, including split
//   sevens.
// @param pawns - Board after landing, needed when a pawn enters home.
// =================================================================================
export function soundMove(hop, index, pawns) {
  if (!effects || context.state !== 'running' || document.hidden) return
  if (hop.swap != null || hop.to < 0) {
    if (effectsMuted) return
    if (hop.swap != null) return play(effects, 0, chimeDuration)
    if (hop.to === -1) play(effects, gateStart, bellStart - gateStart)
    return
  }
  if (!countMuted) play(counts, index * countDuration, countDuration)
  if (effectsMuted) return
  // Every color enters home on 68. Later hops in that lane use 69–71.
  if (hop.to === 68) {
    // A split seven can switch to a partner, so check the moving pawn's color.
    const first = Math.floor(hop.id / 4) * 4
    const full = pawns.slice(first, first + 4).every(

      // Check that each pawn of the moving color has reached its home lane.
      (pos) => pos >= 68
    )
    if (full) play(effects, winStart, effects.duration - fireworksDuration - winStart)
    else play(effects, bellStart, winStart - bellStart)
  }
  if (hop.hit != null) play(effects, chimeDuration, chimeDuration, 0.46)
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
  const start = context.currentTime
  play(effects, effects.duration - fireworksDuration, fireworksDuration)

  // Read elapsed seconds directly from the audio timeline.
  return () => context.currentTime - start
}
