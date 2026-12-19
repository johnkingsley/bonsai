// =================================================================================
// Check the browser's voice diagnostics against sample WebRTC reports without
// opening a live call.
// =================================================================================

import test from 'node:test'
import assert from 'node:assert/strict'
import { describeStats } from '../public/diagnostics.js'

test('voice statistics follow the selected pair and separate incoming from outgoing loss',

  // Verify the selected route and distinguish reports of loss here and at the other
  // end.
  () => {
    const report = new Map([
      ['unused', { type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'relay' }],
      ['transport', { type: 'transport', selectedCandidatePairId: 'chosen' }],
      ['chosen', { type: 'candidate-pair', localCandidateId: 'host', remoteCandidateId: 'host' }],
      ['host', { candidateType: 'host' }],
      ['relay', { candidateType: 'relay' }],
      ['out', { type: 'outbound-rtp', kind: 'audio', packetsSent: 51, remoteId: 'feedback' }],
      ['feedback', { type: 'remote-inbound-rtp', packetsLost: 2 }],
      ['in', { type: 'inbound-rtp', mediaType: 'audio', packetsReceived: 42, packetsLost: 0, totalAudioEnergy: 0 }],
    ])
    const stats = describeStats(report)
    assert.match(stats, /^Direct/)
    assert.match(stats, /Sent 51 packets · Lost at peer 2/)
    assert.match(stats, /Received 42 packets · Lost here 0/)
    assert.match(stats, /Incoming energy 0/)
    report.get('chosen').remoteCandidateId = 'relay'
    assert.match(describeStats(report), /^TURN relay/)
  }
)

test('missing audio stats are distinct from silence or zero packets',

  // Check that missing readings stay visibly distinct from measured zeroes.
  () => {
    const stats = describeStats(new Map())
    assert.match(stats, /Route unknown/)
    assert.match(stats, /Received —/)
    assert.match(stats, /Incoming energy —/)
  }
)
