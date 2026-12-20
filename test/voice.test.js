// =================================================================================
// Exercise Bonsai's voice poll loop with a simulated browser and an unanswered
// offer. Advance time explicitly to verify transport changes and quota waits.
// =================================================================================

import test from 'node:test'
import assert from 'node:assert/strict'

test('a stalled offer releases its allocation and backs off through TCP and TLS',

  // Simulate the offerer while the remote participant never sends an answer.
  async t => {
    const controls = new Map()
    const attempts = []
    let poll
    const clock = t.mock.method(Date, 'now',

      // Supply the starting time for the initial round.
      () => 0
    )
    t.mock.method(globalThis, 'setTimeout',

      // Capture the next scheduled voice poll instead of waiting in real time.
      callback => { poll = callback }
    )
    t.after(

      // Remove browser stand-ins after the simulated call ends.
      () => {
        for (const key of ['document', 'window', 'AudioContext', 'RTCPeerConnection']) delete globalThis[key]
      }
    )

    // Return a stable control for each selector and keep the meter panel closed.
    function control(selector) {
      if (!controls.has(selector)) controls.set(selector, Object.assign(new EventTarget(), {
        querySelector: control,

        // Let the controls read their initial accessibility state.
        getAttribute() {},

        // Ignore browser-only changes to accessibility labels.
        setAttribute() {},

        // Let the diagnostics panel clear its rows on departure.
        replaceChildren() {},
      }))
      return controls.get(selector)
    }

    globalThis.document = control('document')
    globalThis.AudioContext = class {

      // Supply a speaker control without producing audio.
      createGain() {
        return {
          gain: { value: 1 },

          // No output device is needed for a stalled connection.
          connect() {},
        }
      }

      // Accept startup and cleanup calls from the voice UI.
      async resume() {}

      // Release the simulated speaker.
      close() {}
    }
    globalThis.RTCPeerConnection = class {
      connectionState = 'new'

      // Record the transport options for each new browser connection.
      constructor(config) {
        this.config = config
        attempts.push(this)
      }

      // Provide a sender for the muted local participant.
      addTransceiver() { return { sender: {} } }

      // Return a minimal description for the simulated API.
      async createOffer() { return { sdp: 'offer' } }

      // Leave the connection waiting for an answer.
      async setLocalDescription() {}

      // Record when the client releases a failed connection.
      close() { this.closed = true }
    }
    globalThis.window = Object.assign(new EventTarget(), { AudioContext, RTCPeerConnection, AbortSignal })
    const { setupVoice } = await import('../public/voice.js')
    const urls = ['turn:example.test', 'turn:example.test?transport=tcp', 'turns:example.test']

    // Provide the same silent peer and supply credentials only on join.
    async function api(op, data) {
      return { id: 'a', peers: [{ id: 'b', name: 'Guest' }], iceServers: data.join ? [{ urls }] : undefined }
    }

    // Advance to the next browser poll using milliseconds since the first offer.
    async function advance(now) {
      clock.mock.mockImplementation(

        // Hold the clock steady while processing this poll.
        () => now
      )
      await poll()
    }

    setupVoice({ joined: true }, api, assert.fail)
    assert.equal(control('#voice-chat').hidden, true)
    control('#join-audio').onclick()
    assert.equal(control('#voice-chat').hidden, false)
    assert.equal(control('#mic-label').textContent, 'Mic muted')
    assert.equal(control('#mic-switch').onclick, control('#mic').onclick)
    await new Promise(setImmediate)
    assert.equal(control('#participant-count').textContent, '(2)')
    assert.equal(control('#voice-status').textContent, 'You (muted) · Guest (connecting)')
    assert.deepEqual(attempts[0].config.iceServers[0].urls, [urls[0]])
    attempts[0].onicecandidateerror({ errorCode: 486, url: urls[0] })
    await advance(20001)
    assert.equal(attempts[0].closed, true)
    await advance(30000)
    assert.equal(attempts.length, 1)
    await advance(30001)
    assert.deepEqual(attempts[1].config.iceServers[0].urls, [urls[1]])
    assert.equal(attempts[1].config.iceTransportPolicy, 'relay')
    attempts[1].connectionState = 'failed'
    await advance(31000)
    assert.equal(attempts[1].closed, true)
    await advance(34999)
    assert.equal(attempts.length, 2)
    await advance(35000)
    assert.deepEqual(attempts[2].config.iceServers[0].urls, [urls[2]])
    assert.equal(attempts[2].config.iceTransportPolicy, 'relay')
    // Simulate keyboard focus returning to the join button on departure.
    control('#join-audio').focus = () => {}
    control('#leave-audio').onclick()
    assert.equal(control('#voice-chat').hidden, true)
    assert.equal(control('#join-audio').hidden, false)
  }
)
