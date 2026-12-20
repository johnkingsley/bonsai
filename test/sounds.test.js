// =================================================================================
// Check the timing of Bonsai's recorded sounds against the moves they accompany
// using a simulated browser audio context and the actual WAV files.
// =================================================================================

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { replayDuration, replaySteps } from '../public/timing.js'
import { advance } from '../moves.js'

test('each hop plays a positive count, with separate block, swap and capture sounds',

  // Record the clips scheduled for movement and verify playback and mute controls.
  async (t) => {
    const button = {
      hidden: true,

      // Accept accessibility updates on the simulated game sound button.
      setAttribute() {}
    }
    const counting = {
      hidden: true,

      // Accept accessibility updates on the simulated counting button.
      setAttribute() {}
    }
    const playing = []
    let audio
    const originalFetch = globalThis.fetch
    t.after(

      // Restore the original fetch function and remove the browser stand-ins.
      () => {
        globalThis.fetch = originalFetch
        delete globalThis.document
        delete globalThis.AudioContext
      }
    )
    globalThis.document = {

      // Return the counting control or the main sound control for the requested
      // selector.
      querySelector: (selector) => selector === '#counting' ? counting : button,

      // Allow the sound module to register listeners without a real browser.
      addEventListener() {}
    }

    // Serve the local audio files through the browser's expected response interface.
    globalThis.fetch = async (path) => new Response(readFileSync('public' + path))
    let resumes = 0
    globalThis.AudioContext = class {
      currentTime = 0
      state = 'suspended'

      // Record each attempt to unlock playback and simulate a running audio context.
      async resume() {
        resumes++
        this.state = 'running'
        audio = this
      }

      // Read the sample rate and estimate mono duration from the WAV header and file
      // size.
      decodeAudioData(data) {
        const rate = new DataView(data).getUint32(24, true)
        return { rate, duration: (data.byteLength - 44) / (2 * rate) }
      }

      // Create a simulated audio source whose playback can be inspected later.
      createBufferSource() {
        return {

          // Accept a connection to the output without playing any audio.
          connect() {},

          // Record the scheduled time, clip range and source for later checks.
          start(at, offset, duration) {
            playing.push({ at, offset, duration, source: this })
          },

          // Mark this source as stopped so the test can verify mute behavior.
          stop() { this.stopped = true },
        }
      }
    }
    const {
      captureClips, prepareSounds, setupSounds, soundMove, soundCapture, startFireworks, homeDance, waitForSounds,
    } = await import('../public/sounds.js')
    // The Start game gesture must unlock playback before any async work,
    // even though the table and its sound controls are still hidden.
    const loading = prepareSounds()
    assert.equal(resumes, 1)
    assert.equal(button.hidden, true)
    await loading
    setupSounds()
    assert.equal(resumes, 1)
    // A home hop can continue after its number, but the dance waits for the bell.
    soundMove({ id: 0, to: 68 }, 0)
    let released = false
    const ready = waitForSounds().then(

      // Model replay starting the next hop only when audio has drained.
      () => { released = true }
    )
    const nextHomeHop = waitForSounds(true)
    playing[0].source.onended()
    await nextHomeHop
    await new Promise(setImmediate)
    assert.equal(released, false)
    playing[1].source.onended()
    await ready
    assert.equal(released, true)

    // Interrupting audio or muting a channel cannot leave playback waiting.
    soundMove({ to: 1 }, 0)
    const paused = waitForSounds()
    audio.state = 'suspended'
    audio.onstatechange()
    await paused
    assert.ok(playing.at(-1).source.stopped)
    audio.state = 'running'
    homeDance()
    const muted = waitForSounds()
    button.onclick()
    await muted
    assert.ok(playing.at(-1).source.stopped)
    button.onclick()
    playing.length = 0

    for (const [index, to] of [67, 66, 65, 64].entries()) soundMove({ to }, index)
    let draw = 0
    t.mock.method(Math, 'random',

      // Select a known capture clip without changing the game engine.
      () => draw
    )
    soundMove({ to: 65, hit: 0 }, 0)
    soundCapture()
    soundMove({ to: 10, swap: 0 }, 0)
    assert.deepEqual(playing.map(

      // Convert each clip offset to milliseconds to check counts and chimes.
      (p) => Math.round(p.offset * 1000)
    ), [0, 560, 1120, 1680, 0, 0, 0])
    assert.deepEqual(playing.map(

      // Use each recording's sample rate to distinguish speech from effects.
      (p) => p.source.buffer.rate
    ), [24000, 24000, 24000, 24000, 24000, 16000, 16000])
    assert.equal(playing[5].at, playing[4].at + playing[4].duration)
    const captures = playing[5].source.buffer
    assert.notEqual(captures, playing[6].source.buffer)
    assert.equal(captures.duration, 28.8)
    soundMove({ to: -1 }, 0)
    assert.equal(playing.at(-1).offset, 0.8)
    assert.equal(playing.at(-1).at, playing[6].at + playing[6].duration)
    assert.ok(Math.abs(playing.at(-1).duration - 4.34) < 0.001)
    button.onclick()
    for (const { source } of playing) {
      assert.equal(!!source.stopped, source.buffer.rate === 16000)
    }
    soundMove({ id: 0, to: 68 }, 0)
    soundMove({ to: -1 }, 0)
    soundMove({ to: 10, swap: 0 }, 0)
    startFireworks()
    assert.equal(playing.length, 9)
    assert.equal(playing.at(-1).source.buffer.rate, 24000)
    button.onclick()
    soundMove({ to: 12 }, 1)
    assert.equal(playing.at(-1).offset, 0.56)

    playing.length = 0
    for (const [index, to] of [67, 68, 69, 70, 71].entries()) {
      soundMove({ id: 0, to }, index)
    }
    assert.deepEqual(playing.map(

      // Compare count and bell offsets as a pawn moves through its home lane.
      (p) => Math.round(p.offset * 1000)
    ), [0, 560, 5140, 1120, 1680, 2240])
    assert.equal(playing[2].at, playing[1].at)
    assert.equal(playing[3].at, playing[1].at + playing[1].duration)
    assert.ok(playing[5].at < playing[2].at + playing[2].duration)
    assert.ok(Math.abs(playing[2].duration - 2.3695) < 0.001)

    // A partner fills their lane midway through a split seven.
    playing.length = 0
    soundMove({ id: 10, to: 68 }, 3)
    assert.equal(playing.length, 2)
    assert.equal(playing[0].offset, 3 * 0.56)
    assert.equal(playing[1].offset, 5.14)
    const now = performance.now()
    const dance = homeDance()
    assert.equal(playing[2].duration, 5)
    assert.equal(playing[2].source.buffer.duration, 5)
    assert.equal(playing[2].at, playing[1].at + playing[1].duration)
    assert.ok(dance >= now + playing[2].at * 1000)

    // A winning card keeps the number and bell, then goes straight to fireworks.
    playing.length = 0
    const winning = [...replaySteps([{ id: 10, to: 68 }], true)]
    assert.equal(winning[0].celebrate, false)
    soundMove(winning[0].hop, 0)
    const clock = startFireworks()
    assert.equal(clock(), 0)
    assert.ok(Math.abs(playing[2].offset - 7.5095) < 0.001)
    assert.equal(playing[2].duration, 6)
    assert.equal(playing[2].at, playing[1].at + playing[1].duration)

    counting.onclick()
    assert.ok(playing[0].source.stopped)
    assert.ok(!playing[1].source.stopped && !playing[2].source.stopped)
    playing.length = 0
    soundMove({ to: 3 }, 0)
    soundMove({ to: 4, hit: 0 }, 1)
    soundCapture()
    soundMove({ id: 0, to: 68 }, 2)
    assert.deepEqual(playing.map(

      // Identify the effects that still play while counting is muted.
      (p) => p.source.buffer.rate
    ), [16000, 16000])
    button.onclick()
    assert.ok(!counting.disabled)
    soundMove({ to: 4, hit: 0 }, 1)
    soundCapture()
    assert.equal(playing.length, 2)
    button.onclick()
    soundMove({ to: 5 }, 3)
    assert.equal(playing.length, 2)
    counting.onclick()
    soundMove({ to: 6 }, 4)
    assert.equal(playing.at(-1).offset, 4 * 0.56)

    // Sweep consecutive pawns while counting is off. Check every random
    // interval, the actual recording boundaries and interruption on mute.
    counting.onclick()
    playing.length = 0
    assert.equal(captureClips.length, 9)
    let end = 0
    for (const [i, clip] of captureClips.entries()) {
      draw = (i + 0.5) / captureClips.length
      soundCapture()
      assert.equal(playing.length, i + 1)
      const current = playing[i]
      if (i) {
        assert.ok(!playing[i - 1].source.stopped)
        assert.equal(current.at, playing[i - 1].at + playing[i - 1].duration)
      }
      assert.equal(current.source.buffer, captures)
      assert.equal(current.offset, end)
      assert.ok(current.duration > 0)
      assert.equal(current.duration, clip.end - clip.start)
      end = clip.end
    }
    assert.equal(end, captures.duration)
    button.onclick()
    assert.ok(playing.at(-1).source.stopped)
  }
)

test('a split seven celebrates before changing pawns and retains every capture',

  // Continue counting through home, a sweep and a second entry by another pawn.
  () => {
    const motion = [
      { id: 0, to: 68 }, { id: 0, to: 69 }, { id: 0, to: 70 },
      { id: 1, to: 3, hit: 4 }, { id: 1, to: 4, hit: 8 },
      { id: 2, to: 68 }, { id: 3, to: 71 },
    ]
    const steps = [...replaySteps(motion)]
    for (const [index, step] of steps.entries()) {
      assert.equal(step.index, index)
      assert.equal(step.continuing, index < 2)
      assert.equal(step.celebrate, index === 2 || index === 5)
      assert.equal(step.hop.hit, motion[index].hit)
    }
  }
)

test('bot pacing includes count playback, captures and the home dance',

  // Reserve audio after landing and keep the two halves of a swap simultaneous.
  () => {
    assert.equal(replayDuration([]), 0)
    const pair = [{ id: 0, to: 68, duration: 560 }, { id: 0, to: 69, duration: 560 },
      { id: 1, to: 68, duration: 560 }]
    assert.equal(replayDuration(pair), 15059)
    assert.equal(replayDuration([{ to: 1, duration: 560 }]), 720)
    assert.equal(replayDuration([{ to: 10, swap: 0, duration: 1600 }]), 1600)
    assert.equal(replayDuration([{ to: -1, duration: 800 }]), 5140)
    assert.equal(replayDuration([{ to: 68, duration: 560 }, { to: 69, duration: 560 }]), 7530)
    assert.equal(replayDuration([{ to: 1, hit: 0, duration: 660 }]), 6070)
    assert.equal(replayDuration([{ to: 1, hit: 0, duration: 660 }, { to: 2, hit: 4, duration: 660 }]), 12140)
  }
)

test('all 13 counts fit the recorded number slots',

  // Verify that each number has sound followed by silence within its scheduled hop.
  () => {
    const wav = readFileSync('public/counts.wav')
    const rate = wav.readUInt32LE(24)
    const samples = wav.readUInt32LE(40) / 2
    const motion = []
    advance({ n: 2 }, [1], 0, 13, false, motion)
    assert.equal(motion.length, 13)
    assert.equal(samples, rate * 13 * 560 / 1000)
    for (const [i, hop] of motion.entries()) {
      assert.equal(hop.duration, 560)
      const clip = wav.subarray(44 + i * samples * 2 / 13, 44 + (i + 1) * samples * 2 / 13)
      assert.ok(clip.some(

        // Look for a nonzero byte so an entirely silent count fails the test.
        (byte) => byte !== 0
      ))
      assert.ok(clip.subarray(-rate * 2 * 5 / 1000).every(

        // Require silence in the last five milliseconds to avoid clipping the next count.
        (byte) => byte === 0
      ))
    }
  }
)
