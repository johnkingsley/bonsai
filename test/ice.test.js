// =================================================================================
// Verify Bonsai's handling of late ICE candidates, retries and per-peer diagnostics.
// =================================================================================

import test from 'node:test'
import assert from 'node:assert/strict'
import { failureReason, hasRelay, iceConfig, nextMode, receive, retryDelay } from '../public/ice.js'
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
    assert.equal(failureReason(peer, { ...failed, round: 'old' }, 50000), null)
    pc.connectionState = 'disconnected'
    assert.equal(failureReason(peer, undefined, 51000), null)
    assert.match(failureReason(peer, failed, 51000), /participant/)
    assert.match(failureReason(peer, undefined, 71000), /timed out/)
    pc.iceConnectionState = 'failed'
    assert.match(failureReason(peer, undefined, 52000), /failed/)
  }
)

test('a failed TURN retry identifies the missing relay route without showing addresses',

  // Keep the last attempt visible while the browser tries a different route.
  () => {
    const info = describeConnection({
      pc: { iceConnectionState: 'checking' }, mode: 'tcp', complete: true,
      local: new Set(), remote: new Set(['private route']), previous: 'Connection timed out',
    })
    assert.match(info, /TURN over TCP/)
    assert.match(info, /No TURN route found/)
    assert.match(info, /Connection timed out/)
    assert.doesNotMatch(info, /private route/)
  }
)

test('each round uses only its configured transports and current credentials',

  // Simulate production URLs, rotation and installations with fewer transports.
  () => {
    const stun = 'stun:example.test'
    const udp = 'turn:example.test?transport=udp'
    const tcp = 'turn:example.test?transport=tcp'
    const tls = 'turns:example.test?transport=tcp'
    const entry = { urls: [udp, tcp, tls], username: 'test', credential: 'first' }
    const servers = [{ urls: stun }, entry]
    assert.deepEqual(iceConfig(servers, 'udp'), {
      iceServers: [{ urls: [stun] }, { ...entry, urls: [udp] }], iceTransportPolicy: 'all',
    })
    assert.equal(nextMode(servers, 'udp'), 'tcp')
    entry.credential = 'renewed'
    for (const [mode, url] of [['tcp', tcp], ['tls', tls]]) {
      assert.deepEqual(iceConfig(servers, mode), {
        iceServers: [{ ...entry, urls: [url] }], iceTransportPolicy: 'relay',
      })
    }
    assert.equal(nextMode(servers, 'tcp'), 'tls')
    assert.equal(nextMode(servers, 'tls'), 'udp')
    assert.equal(nextMode([{ urls: tls }], 'udp'), 'tls')
    assert.equal(nextMode([{ urls: stun }], 'udp'), 'udp')
    assert.equal(nextMode(undefined, 'udp'), 'udp')
    assert.deepEqual(iceConfig([{ urls: 'turn:example.test' }], 'udp').iceServers, [{ urls: ['turn:example.test'] }])
  }
)

test('quota errors get longer waits and successful connections reset backoff',

  // Check the retry clock and verify that a subsequent outage starts fresh.
  () => {
    assert.equal(retryDelay(1, false), 2000)
    assert.equal(retryDelay(2, false), 4000)
    assert.equal(retryDelay(1, true), 10000)
    assert.equal(retryDelay(3, true), 40000)
    assert.equal(retryDelay(20, true), 60000)
    assert.equal(retryDelay(20, false), 60000)
    const peer = { pc: { connectionState: 'connected' }, round: 'test', failures: 3 }
    assert.equal(failureReason(peer, undefined, 100), null)
    assert.equal(peer.failures, 0)
    assert.match(describeConnection({ previous: 'Failed', retryAt: 10000 }, 1500), /Retrying in 9 s/)
  }
)

test('diagnostics distinguish relay routes and keep quota errors visible',

  // An unreachable endpoint on another interface must not obscure error 486.
  () => {
    const info = describeConnection({
      pc: { iceConnectionState: 'checking' }, mode: 'udp', hasUdp: true, quota: true,
      issue: 'TURN endpoint unreachable (701)', local: new Set(['private typ host', 'private typ relay']),
      remote: new Set(['private typ srflx']),
    })
    assert.match(info, /Direct or TURN over UDP/)
    assert.match(info, /Local routes 2 · Remote routes 1/)
    assert.match(info, /Relay routes · Local 1 · Remote 0/)
    assert.match(info, /allocation quota exceeded \(486\)/)
    assert.doesNotMatch(info, /private|701/)
  }
)
