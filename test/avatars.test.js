// =================================================================================
// Check Bonsai's portrait artwork and five-second expressions without a browser.
// =================================================================================

import test from 'node:test'
import assert from 'node:assert/strict'
import { animals, avatar, animateAvatars, react, scheduleDance, setFireworksTime } from '../public/avatars.js'

test('each animal and the bot robot have the parts needed for speech and reactions',

  // Verify that the animation loop can address every portrait using the same selectors.
  () => {
    assert.equal(animals.length, 20)
    for (const id of [...animals.keys(), 'robot']) {
      const svg = avatar(id, 'Guest')
      for (const part of ['avatar-shadow', 'actor', 'arm', 'eye', 'mouth', 'tongue', 'head', 'grief', 'sparkle']) {
        assert.ok(svg.includes('class="' + part + '"'))
      }
      assert.ok(!svg.includes('undefined'))
    }
    const first = avatar(0, 'Player')
    const second = avatar(0, 'Viewer')
    const target = first.match(/href="#([^"]+)"/)[1]
    assert.ok(first.includes('id="' + target + '"'))
    assert.ok(!second.includes(target + '"'))
    assert.ok(!avatar(0).includes('avatar-shadow'))
    assert.equal(avatar(null), '')
    assert.match(avatar('robot'), /aria-label="Robot"/)
  }
)

test('captures, queued home entries and viewer reactions keep independent five-second clocks',

  // Drive the actual animation frames with a test clock and minimal SVG elements.
  (t) => {
    let frame
    const faces = []

    // Record the classes and mouth shape assigned to each visible avatar.
    function face(person) {
      const classes = new Set()
      const svg = {
        dataset: { person },
        classes,
        classList: {

          // Simulate classList.toggle with the supplied boolean.
          toggle(key, on) {
            if (on) classes.add(key)
            else classes.delete(key)
          },
        },

        // Save the generated speech path without requiring an SVG renderer.
        querySelector(selector) {
          return {

            // Record only the mouth so other transforms cannot overwrite it.
            setAttribute(key, value) {
              if (selector === '.mouth') svg.mouth = value
            },
          }
        },

        // The test checks the face and timing independently of eyes and arms.
        querySelectorAll() { return [] },
      }
      faces.push(svg)
      return svg
    }
    const bot = face('Bot')
    const viewer = face('Viewer')
    globalThis.document = {

      // Accept the page visibility listener for this foreground test.
      addEventListener() {},

      // Supply both participants on each redraw.
      querySelectorAll() { return faces },
    }

    // Capture the next frame for deterministic playback.
    globalThis.requestAnimationFrame = callback => { frame = callback }
    t.after(

      // Release the simulated browser before other tests run.
      () => {
        delete globalThis.requestAnimationFrame
        delete globalThis.document
      }
    )
    let speech = 1
    animateAvatars(

      // Only the viewer is speaking.
      name => name === 'Viewer' ? speech : 0,
      { matches: false }
    )
    react('Bot', 'sad', 100)
    scheduleDance('Bot', 2000)
    scheduleDance('Bot', 7000)
    react('Viewer', 'dance', 100)
    frame(1000)
    assert.deepEqual([...bot.classes], ['sad'])
    assert.deepEqual([...viewer.classes], ['speaking', 'dancing'])
    assert.notEqual(bot.mouth, viewer.mouth)
    frame(2000)
    assert.deepEqual([...bot.classes], ['sad', 'dancing'])
    frame(5100)
    assert.deepEqual([...bot.classes], ['dancing'])
    assert.deepEqual([...viewer.classes], ['speaking'])
    assert.notEqual(bot.mouth, viewer.mouth)
    speech = 0
    frame(7000)
    assert.equal(viewer.classes.size, 0)
    assert.ok(bot.classes.has('dancing'))
    frame(12000)
    assert.equal(bot.classes.size, 0)

    // Winners dance and losers look sad for the full show. Viewers stay neutral.
    const player = face('Player')
    const partner = face('Partner')
    const results = new Map([['Player', true], ['Partner', true], ['Bot', false]])
    for (const elapsed of [0, 5.9]) {
      setFireworksTime(elapsed, results)
      frame(13000 + elapsed * 1000)
      for (const svg of [player, partner]) assert.deepEqual([...svg.classes], ['dancing'])
      assert.deepEqual([...bot.classes], ['sad'])
      assert.equal(viewer.classes.size, 0)
    }
    setFireworksTime(null)
    frame(19000)
    for (const svg of faces) assert.equal(svg.classes.size, 0)
  }
)
