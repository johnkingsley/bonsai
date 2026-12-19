// =================================================================================
// Exercise bot choices in fixed board positions and check how public plays affect
// the strategy's estimates.
// =================================================================================

import test from 'node:test'
import assert from 'node:assert/strict'
import { start, act, bot } from '../game.js'

// =================================================================================
// Set up the bot's hand and board for an immediate turn with no pending exchange.
//
// @param cards - Card IDs for the bot in seat zero.
// @param pieces - Optional map of pawn IDs to positions, empty by default.
// @param n - Player count, defaulting to four.
// =================================================================================
function position(cards, pieces = {}, n = 4) {
  const g = start(n)
  g.turn = g.exchange = 0
  g.hands[0] = cards
  Object.assign(g.pawns, pieces)
  return g
}

test('set up the backward four, then play into home',

  // Check a three-play shortcut from the nest through a backward four into home.
  () => {
    const g = position([12, 3, 5], { 0: 20 })
    for (const pos of [-1, 64, 70]) {
      g.turn = 0
      bot(g, 0)
      assert.equal(g.pawns[1], pos)
    }
  }
)

test('take a winning move even when a capture is available',

  // Verify that a guaranteed finish outweighs a tempting capture.
  () => {
    const g = position([1, 2], { 0: 65, 1: 69, 2: 70, 3: 71, 4: 67 }, 2)
    bot(g, 0)
    assert.equal(g.winner, 0)
  }
)

test('swap with a jack to jump ahead and set an opponent back',

  // Check that a Jack improves the bot's position at an opponent's expense.
  () => {
    const g = position([10], { 0: 20, 4: 65 })
    bot(g, 0)
    assert.equal(g.pawns[0], 65)
    assert.equal(g.pawns[4], 20)
  }
)

test('split a seven for two captures and a home entry',

  // Look for a seven that combines two captures with progress into home.
  () => {
    const g = position([6], { 0: 60, 1: 64, 4: 61, 5: 66 })
    bot(g, 0)
    assert.deepEqual(g.pawns.slice(4, 6), [-2, -2])
    assert.ok(g.pawns[1] >= 68)
  }
)

test('finish and spend the rest of a seven on the partner',

  // Check that the bot uses leftover steps for its partner after finishing.
  () => {
    const g = position([6], { 0: 64, 1: 69, 2: 70, 3: 71, 8: 34 })
    bot(g, 0)
    assert.equal(g.pawns[0], 68)
    assert.equal(g.pawns[8], 37)
  }
)

test('avoid capturing a partner',

  // Verify that the chosen move spares a teammate's pawn.
  () => {
    const g = position([5], { 0: 10, 1: 22, 8: 16 })
    bot(g, 0)
    assert.equal(g.pawns[8], 16)
  }
)

test('pass a starter to a stranded partner and a four to a ready partner',

  // Compare the cards passed to a partner in the nest and one already on start.
  () => {
    for (const [pos, card] of [[-2, 12], [-1, 3]]) {
      const g = position([1, 3, 12], { 0: 5, 8: pos })
      g.exchange = 1
      bot(g, 0)
      assert.deepEqual(g.passes[0], [card])
    }
  }
)

test('keep the only opener when passing to opponents',

  // Confirm that passing to an opponent preserves the bot's only way out of the
  // nest.
  () => {
    for (const n of [2, 3]) {
      const g = position([12, 1, 5], {}, n)
      g.exchange = n === 2 ? 2 : 1
      bot(g, 0)
      assert.ok(!g.passes[0].includes(12))
    }
  }
)

test('prioritize escaping a sweep only while sevens remain unseen',

  // Compare the same position before and after every seven has been seen.
  () => {
    for (const sevens of [0, 4]) {
      const g = position([11], { 0: 50, 1: 10, 4: 46, 5: 2 }, 2)
      g.played[7] = sevens
      bot(g, 0)
      assert.equal(g.history[0].steps[0].id, sevens ? 1 : 0)
    }
  }
)

test('count public discards across hands and reset on shuffle, including old saves',

  // Check how public rank counts survive deals, reset on shuffle and initialize for
  // legacy games.
  () => {
    const g = position([6, 19], {}, 2)
    delete g.played
    act(g, 0, { discardAll: true })
    assert.equal(g.played[7], 2)
    g.hands[1] = [32]
    act(g, 1, { card: 32, path: 0 })
    assert.equal(g.played[7], 3)
    g.deck = []
    g.exchange = 0
    g.hands = [[45], []]
    g.turn = 0
    act(g, 0, { card: 45, path: 0 })
    assert.equal(g.played[7], 0)
  }
)
