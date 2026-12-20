// =================================================================================
// Exercise Bonsai's legal moves, exchanges, discards and replay data in
// controlled positions and full bot matches.
// =================================================================================

import test from 'node:test'
import assert from 'node:assert/strict'
import { start, act, bot, choices, dealsLeft } from '../game.js'

// =================================================================================
// Start a four-player turn with a known hand and optional pawn positions.
// The pieces object maps pawn IDs to the position codes documented in game.js.
//
// @param cards - Card IDs to place in seat zero's hand.
// @param pieces - Optional map of pawn IDs to positions, empty by default.
// =================================================================================
function fixture(cards, pieces = {}) {
  const g = start(4)
  Object.assign(g.pawns, pieces)
  g.hands[0] = cards
  g.turn = 0
  g.exchange = 0
  return g
}

test('forced moves, occupied starts and joker-last discards',

  // Check that legal plays take priority over discards and a blocked Joker waits
  // until last.
  () => {
    const g = fixture([52, 3, 6], { 0: -1, 4: 4 })
    assert.deepEqual(Object.keys(choices(g, 0)), ['3', '6'])
    assert.equal(choices(g, 0)[3][0][0].p[0], 64)
    g.pawns[0] = 1
    g.pawns[1] = -1
    g.hands[0] = [52, 10]
    g.pawns[4] = -1
    assert.equal(
      choices(g, 0)[10].some(

        // Look for a Jack swap that would illegally involve a protected pawn.
        (p) => p[0]?.swap != null
      ),
      false
    )
    g.pawns[0] = 16
    g.pawns[1] = 68
    g.pawns[2] = 69
    g.pawns[3] = 70
    assert.deepEqual(choices(g, 0), { 10: [[]] })
  }
)

test('four shortcut and seven sweep into home',

  // Verify the backward shortcut and the captures on a seven that enters home.
  () => {
    const g = fixture([3, 6], { 0: -1, 4: 65, 5: 67 })
    act(g, 0, { card: 3, path: 0 })
    g.turn = 0
    act(g, 0, { card: 6, path: 0 })
    assert.deepEqual(g.history[1].motion.map(

      // Read each backward landing in playback order.
      (hop) => hop.to
    ), [67, 66, 65, 64])
    assert.deepEqual(g.history[0].motion.map(

      // Read the seven's landings across the boundary into home.
      (hop) => hop.to
    ), [65, 66, 67, 68, 69, 70, 71])
    assert.deepEqual(g.history[0].motion.filter(

      // Keep only hops that captured another pawn.
      (hop) => hop.hit != null
    ).map(

      // Collect captured pawn IDs in the order they were hit.
      (hop) => hop.hit
    ), [4, 5])
    assert.equal(g.pawns[0], 71)
    assert.equal(g.pawns[4], -2)
    assert.equal(g.pawns[5], -2)
  }
)

test('split seven can finish one home and help partner',

  // Verify that finishing a color can transfer control midway through a seven.
  () => {
    const g = fixture([6], { 0: 64, 1: 69, 2: 70, 3: 71, 8: 34 })
    const moves = choices(g, 0)[6]
    assert.ok(moves.some(

      // Find the path that spends four steps finishing and three advancing the partner.
      ([a, b]) => a.steps === 4 && b.id === 8 && b.p[8] === 37
    ))
    g.pawns[8] = -2
    assert.deepEqual(choices(g, 0), { 6: [[]] })
  }
)

test('cannot cross an empty start backwards or occupied one forwards',

  // Exercise the distinct restrictions on crossing starts in either direction.
  () => {
    const g = fixture([3, 1], { 0: 18 })
    assert.ok(!choices(g, 0)[3])
    g.pawns[0] = 16
    g.pawns[4] = -1
    assert.ok(!choices(g, 0)[1])
    g.pawns[4] = -2
    assert.equal(choices(g, 0)[1][0][0].p[0], 18)
  }
)

test('jack can swap on track and cannot reach home by jumping',

  // Check the Jack's swap targets and the rule against jumping in a home lane.
  () => {
    const g = fixture([10], { 0: 63, 1: 68, 4: 6 })
    const m = choices(g, 0)[10]
    assert.equal(m.length, 1)
    assert.equal(m[0][0].swap, 4)
    act(g, 0, { card: 10, path: 0 })
    const [swap] = g.history[0].motion
    assert.deepEqual([swap.id, swap.swap, swap.to], [0, 4, 6])
  }
)

test('replay counts each landing, skips start stars and captures only on landing',

  // Confirm that starts cost no hop and ordinary moves capture only at the
  // destination.
  () => {
    const g = fixture([5], { 0: 14, 4: 17, 5: 20 })
    act(g, 0, { card: 5, path: 0 })
    const { motion } = g.history[0]
    assert.deepEqual(motion.map(

      // Collect landing positions to check how the start was crossed.
      (hop) => hop.to
    ), [15, 16, 17, 18, 19, 20])
    assert.deepEqual(motion.map(

      // Preserve empty hops so the capture's exact place in the sequence is visible.
      (hop) => hop.hit ?? null
    ), [null, null, null, null, null, 5])
  }
)

test('split seven plays each pawn in order, including a partner taking over',

  // Verify the replay changes pawn and color at the correct step of a split seven.
  () => {
    const g = fixture([6], { 0: 64, 1: 69, 2: 70, 3: 71, 8: 34 })
    const path = choices(g, 0)[6].findIndex(

      // Locate the legal path that hands the remaining steps to pawn eight.
      ([a, b]) => a.steps === 4 && b.id === 8
    )
    act(g, 0, { card: 6, path })
    assert.deepEqual(g.history[0].motion.map(

      // Pair each landing with the pawn that made it.
      ({ id, to }) => [id, to]
    ), [
      [0, 65], [0, 66], [0, 67], [0, 68], [8, 35], [8, 36], [8, 37],
    ])
  }
)

// Exercise complete matches and check that no two pawns share a track hole.
for (const n of [2, 3, 4])
  test(n + ' players complete a match',

    // Play to a winner and compare each recorded move with the resulting board.
    () => {
      const g = start(n)
      for (let k = 0; k < 8000 && g.winner == null; k++) {
        const replay = g.pawns.slice()
        const count = g.playCount ?? 0
        bot(g, g.exchange ? g.passes.indexOf(null) : g.turn)
        if (g.playCount > count) {
          for (const { id, to, hit, swap } of g.history[0].motion ?? []) {
            if (swap != null) replay[swap] = replay[id]
            if (hit != null) replay[hit] = -2
            replay[id] = to
          }
          assert.deepEqual(replay, g.pawns)
        }
        const track = g.pawns.filter(

          // Limit collision checks to the shared track because home lanes are private.
          (v) => v >= 0 && v < 68
        )
        assert.equal(new Set(track).size, track.length)
      }
      assert.ok(g.winner != null)
    }
  )

test('discard all is optional and only allowed on a blocked turn',

  // Check when discarding a whole hand is forbidden and when a single discard
  // remains legal.
  () => {
    const g = fixture([1, 5, 8])
    assert.throws(

      // Attempt a discard from the seat that is waiting its turn.
      () => act(g, 1, { discardAll: true })
    )
    g.exchange = 1
    assert.throws(

      // Try to discard before the exchange is complete.
      () => act(g, 0, { discardAll: true })
    )
    g.exchange = 0
    g.hands[0].push(52)
    assert.throws(

      // Try to discard a hand with a playable Joker.
      () => act(g, 0, { discardAll: true })
    )
    g.hands[0].pop()
    act(g, 0, { card: 1, path: 0 })
    assert.deepEqual(g.hands[0], [5, 8])
  }
)

test('discarding a blocked hand puts jokers last and leaves the board intact',

  // Verify the order of discarded cards and confirm that all pawns stayed put.
  () => {
    const g = fixture([52, 10, 11], { 0: 16, 1: 68, 2: 69, 3: 70, 4: -1 })
    const before = g.pawns.slice()
    act(g, 0, { discardAll: true })
    assert.deepEqual(g.pawns, before)
    assert.deepEqual(g.history[0].discarded, [10, 11, 52])
    assert.equal(g.history[0].card, 52)
    assert.equal(g.turn, 1)
    assert.deepEqual(g.hands[0], [])
  }
)
for (const n of [2, 3, 4])
  test(n + ' players skip resting seats and deal when all hands empty',

    // Skip players with empty hands and deal again once everyone is out of cards.
    () => {
      const g = start(n)
      g.exchange = 0
      g.turn = 0
      g.hands = Array.from({ length: n },

        // Give each seat a distinct pair of cards for the discard sequence.
        (_, i) => [1 + i, 5 + i]
      )
      for (let i = 0; i < n - 1; i++) act(g, i, { discardAll: true })
      const last = n - 1
      act(g, last, { card: 1 + last, path: 0 })
      assert.equal(g.turn, last)
      assert.equal(g.round, 1)
      act(g, last, { card: 5 + last, path: 0 })
      assert.equal(g.round, 2)
      assert.equal(g.exchange, n === 2 ? 2 : 1)
      assert.ok(g.hands.every(

        // Check the expected size of each new hand for this player count.
        (h) => h.length === (n === 2 ? 6 : 4)
      ))
    }
  )

for (const [n, total] of [[2, 5], [3, 4], [4, 3]])
  test(n + ' players count down to the next dealer and reset after rotation',

    // End each hand with one blocked card so the real deal logic advances the deck.
    () => {
      const g = start(n)
      const dealer = g.dealer
      for (let left = total - 1; left >= 0; left--) {
        assert.equal(g.dealer, dealer)
        assert.equal(dealsLeft(g), left)
        g.exchange = 0
        for (const hand of g.hands) hand.length = 0
        g.hands[g.turn].push(1)
        act(g, g.turn, { card: 1, path: 0 })
      }
      assert.equal(g.dealer, (dealer + 1) % n)
      assert.equal(dealsLeft(g), total - 1)
    }
  )
