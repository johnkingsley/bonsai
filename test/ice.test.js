// =================================================================================
// Verify Bonsai's handling of late ICE candidates, retries and per-peer diagnostics.
// =================================================================================

import test from 'node:test'
import assert from 'node:assert/strict'
import { failureReason, hasRelay, receive } from '../public/ice.js'
import { describeConnection } from '../public/diagnostics.js'

test('late routes apply once to the matching round after the answer arrives',

  // Replay overlapping polls, including one bad route and a delayed completion.
  async () => {
    const received = []
    const pc = {

      // Record the browser calls and reject one candidate without ending the round.
      async addIceCandidate(value) {
        received.push(value)
        if (value?.candidate === 'bad') throw Error('private browser details')
      },
    }
    const peer = { pc, round: 'new', remote: new Set() }
    const signal = { round: 'new', candidates: ['first'] }
    await receive(peer, signal)
    pc.remoteDescription = { type: 'answer' }
    await receive(peer, { ...signal, round: 'old', complete: true })
    assert.deepEqual(received, [])
    await receive(peer, signal)
    signal.candidates.push('bad', 'late')
    signal.complete = true
    await receive(peer, signal)
    await receive(peer, signal)
    assert.deepEqual(received, [
      { candidate: 'first', sdpMLineIndex: 0 },
      { candidate: 'bad', sdpMLineIndex: 0 },
      { candidate: 'late', sdpMLineIndex: 0 },
      null,
    ])
    assert.equal(peer.issue, 'Browser rejected a remote network route')
  }
)

test('failures belong to one round and a long call can recover from a brief interruption',

  // Check both local failure signals and explicit requests from the answering peer.
  () => {
    assert.equal(hasRelay(undefined), false)
    assert.equal(hasRelay([{ urls: 'stun:example.test' }]), false)
    assert.equal(hasRelay([{ urls: ['stun:example.test', 'turns:example.test'] }]), true)
    assert.equal(hasRelay([{ urls: 'turn:example.test' }]), true)
    const pc = { connectionState: 'connected' }
    const peer = { pc, started: 0, round: 'new' }
    const failed = { round: 'new', failed: true }
    assert.equal(failureReason(peer, { ...failed, round: 'old' }, true, 50000), null)
    pc.connectionState = 'disconnected'
    assert.equal(failureReason(peer, failed, false, 51000), null)
    assert.match(failureReason(peer, failed, true, 51000), /participant/)
    assert.match(failureReason(peer, undefined, true, 71000), /timed out/)
    pc.iceConnectionState = 'failed'
    assert.match(failureReason(peer, undefined, false, 52000), /failed/)
  }
)

test('a failed TURN retry identifies the missing relay route without showing addresses',

  // Keep the last attempt visible while the browser tries a different route.
  () => {
    const info = describeConnection({
      pc: { iceConnectionState: 'checking' }, relay: true, complete: true,
      local: new Set(), remote: new Set(['private route']), previous: 'Connection timed out',
    })
    assert.match(info, /TURN only/)
    assert.match(info, /No TURN route found/)
    assert.match(info, /Connection timed out/)
    assert.doesNotMatch(info, /private route/)
  }
)
