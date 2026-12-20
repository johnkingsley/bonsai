// =================================================================================
// Shared Bonsai recording boundaries and replay timing. Browsers wait for actual
// audio completion while the server reserves time for a bot's preceding play.
// =================================================================================

// counts.wav keeps all 13 numbers at their original speaking speed.
// moves.wav starts with the swap and capture chimes, each 400 ms long.

// Clip boundaries in captures.wav are seconds. The rules use the same list
// for credits so each selectable recording has a matching source and license.
export const captureClips = [
  { start: 0, end: 4.1, id: 167448, label: 'Death is coming', title: 'PB Death is coming.wav', by: 'carmsie', license: 'CC BY 3.0' },
  { start: 4.1, end: 7.6, id: 274448, label: 'Toilet flush', title: 'Toilet Flushing', by: 'lorenzgillner', license: 'CC0' },
  { start: 7.6, end: 10.7, id: 320259, label: 'I am Death', title: 'I am Death.wav', by: 'nicktermer', license: 'CC0' },
  { start: 10.7, end: 14.4, id: 362206, label: 'Wah-wah horn', title: 'horn_fail_wahwah_1.wav', by: 'TaranP', license: 'CC0' },
  { start: 14.4, end: 15.56, id: 369005, label: 'Death groan', title: 'Death 01 (Mouth Fx) man voice', by: 'Flying_Deer_Fx', license: 'CC0' },
  { start: 15.56, end: 19.31, id: 404329, label: 'Distant flush', title: 'Toilet Flush, European, Distant, Lid Up.wav', by: 'InspectorJ (www.jshaw.co.uk)', license: 'CC BY 4.0' },
  { start: 19.31, end: 22.56, id: 412427, label: 'Acoustic guitar', title: 'Fail Sound Effect - Accoustic Guitar', by: 'florianreichelt', license: 'CC0' },
  { start: 22.56, end: 27.41, id: 429196, label: 'Death song', title: 'death2', by: 'Katarina Rose (womb_affliction)', license: 'CC BY 4.0' },
  { start: 27.41, end: 28.8, id: 94989, label: 'Bad chili', title: 'Bad Chili Fart.wav', by: 'deleted_user_1391979', license: 'CC0' },
]

export const countDuration = 0.56
export const chimeDuration = 0.4
export const gateStart = 2 * chimeDuration
export const bellStart = gateStart + 4.34
export const bellDuration = 2.3695
export const fireworksDuration = 6
export const danceDuration = 5
export const travelMs = 160
let longestCaptureMs = 0
for (const clip of captureClips) longestCaptureMs = Math.max(longestCaptureMs, Math.round(1000 * (clip.end - clip.start)))

// =================================================================================
// Identify each home run within a card, keeping the original number for every
// hop. A split seven may continue on another pawn or enter home twice.
//
// @param motion - Ordered hops for one card, left unchanged.
// @param winning - True for the winning card, which replaces home celebrations
//   with fireworks. Defaults to false during ordinary play and bot scheduling.
// =================================================================================
export function* replaySteps(motion, winning = false) {
  let entering = false
  for (const [index, hop] of motion.entries()) {
    if (hop.to === 68) entering = true
    const next = motion[index + 1]
    const continuing = entering && !!next && next.id === hop.id && next.to === hop.to + 1
    yield { hop, index, continuing, celebrate: entering && !continuing && !winning }
    entering = continuing
  }
}

// =================================================================================
// Estimate playback before the next bot moves. Reserve the longest recording
// for each capture because browsers choose clips independently. The bell runs
// alongside the entering pawn's remaining home counts.
//
// @param motion - Ordered replay hops from one card, or an empty list for a discard.
// =================================================================================
export function replayDuration(motion) {
  let ms = 0
  let bellEnd = 0
  for (const { hop, celebrate } of replaySteps(motion)) {
    if (hop.swap != null) ms += hop.duration
    else if (hop.to === -1) ms += hop.duration + 1000 * (bellStart - gateStart)
    else {
      if (hop.to === 68) bellEnd = ms + travelMs + 1000 * bellDuration
      ms += Math.max(hop.duration, travelMs + countDuration * 1000)
      if (hop.hit != null) ms += hop.duration - travelMs + longestCaptureMs
      if (celebrate) ms = Math.max(ms, bellEnd) + 1000 * danceDuration
    }
  }
  return Math.ceil(ms)
}
