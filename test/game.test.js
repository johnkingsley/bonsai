import test from 'node:test'
import assert from 'node:assert/strict'
import { start, act, bot, choices } from '../game.js'

// Start a four-player turn with a known hand and optional pawn positions.
// The pieces object maps pawn IDs to the position codes documented in game.js.
function fixture(cards, pieces = {}) {
  const g = start(4)
  Object.assign(g.pawns, pieces)
  g.hands[0] = cards
  g.turn = 0
  g.exchange = 0
  return g
}

test('forced moves, occupied starts and joker-last discards', () => {
  const g = fixture([52, 3, 6], { 0: -1, 4: 4 })
  assert.deepEqual(Object.keys(choices(g, 0)), ['3', '6'])
  assert.equal(choices(g, 0)[3][0][0].p[0], 64)
  g.pawns[0] = 1
  g.pawns[1] = -1
  g.hands[0] = [52, 10]
  g.pawns[4] = -1
  assert.equal(
    choices(g, 0)[10].some((p) => p[0]?.swap != null),
    false
  )
  g.pawns[0] = 16
  g.pawns[1] = 68
  g.pawns[2] = 69
  g.pawns[3] = 70
  assert.deepEqual(choices(g, 0), { 10: [[]] })
})

test('four shortcut and seven sweep into home', () => {
  const g = fixture([3, 6], { 0: -1, 4: 65, 5: 67 })
  act(g, 0, { card: 3, path: 0 })
  g.turn = 0
  act(g, 0, { card: 6, path: 0 })
  assert.equal(g.pawns[0], 71)
  assert.equal(g.pawns[4], -2)
  assert.equal(g.pawns[5], -2)
})

test('split seven can finish one home and help partner', () => {
  const g = fixture([6], { 0: 64, 1: 69, 2: 70, 3: 71, 8: 34 })
  const moves = choices(g, 0)[6]
  assert.ok(moves.some(([a, b]) => a.steps === 4 && b.id === 8 && b.p[8] === 37))
  g.pawns[8] = -2
  assert.deepEqual(choices(g, 0), { 6: [[]] })
})

test('cannot cross an empty start backwards or occupied one forwards', () => {
  const g = fixture([3, 1], { 0: 18 })
  assert.ok(!choices(g, 0)[3])
  g.pawns[0] = 16
  g.pawns[4] = -1
  assert.ok(!choices(g, 0)[1])
  g.pawns[4] = -2
  assert.equal(choices(g, 0)[1][0][0].p[0], 18)
})

test('jack can swap on track and cannot reach home by jumping', () => {
  const g = fixture([10], { 0: 63, 1: 68, 4: 6 })
  const m = choices(g, 0)[10]
  assert.equal(m.length, 1)
  assert.equal(m[0][0].swap, 4)
})

// Exercise complete matches and check that no two pawns share a track hole.
for (const n of [2, 3, 4])
  test(n + ' players complete a match', () => {
    const g = start(n)
    for (let k = 0; k < 8000 && g.winner == null; k++) {
      bot(g, g.exchange ? g.passes.indexOf(null) : g.turn)
      const track = g.pawns.filter((v) => v >= 0 && v < 68)
      assert.equal(new Set(track).size, track.length)
    }
    assert.ok(g.winner != null)
  })

test('discard all is optional and only allowed on a blocked turn', () => {
  const g = fixture([1, 5, 8])
  assert.throws(() => act(g, 1, { discardAll: true }))
  g.exchange = 1
  assert.throws(() => act(g, 0, { discardAll: true }))
  g.exchange = 0
  g.hands[0].push(52)
  assert.throws(() => act(g, 0, { discardAll: true }))
  g.hands[0].pop()
  act(g, 0, { card: 1, path: 0 })
  assert.deepEqual(g.hands[0], [5, 8])
})

test('discarding a blocked hand puts jokers last and leaves the board intact', () => {
  const g = fixture([52, 10, 11], { 0: 16, 1: 68, 2: 69, 3: 70, 4: -1 })
  const before = g.pawns.slice()
  act(g, 0, { discardAll: true })
  assert.deepEqual(g.pawns, before)
  assert.deepEqual(g.history[0].discarded, [10, 11, 52])
  assert.equal(g.history[0].card, 52)
  assert.equal(g.turn, 1)
  assert.deepEqual(g.hands[0], [])
})
for (const n of [2, 3, 4])
  test(n + ' players skip resting seats and deal when all hands empty', () => {
    const g = start(n)
    g.exchange = 0
    g.turn = 0
    g.hands = Array.from({ length: n }, (_, i) => [1 + i, 5 + i])
    for (let i = 0; i < n - 1; i++) act(g, i, { discardAll: true })
    const last = n - 1
    act(g, last, { card: 1 + last, path: 0 })
    assert.equal(g.turn, last)
    assert.equal(g.round, 1)
    act(g, last, { card: 5 + last, path: 0 })
    assert.equal(g.round, 2)
    assert.equal(g.exchange, n === 2 ? 2 : 1)
    assert.ok(g.hands.every((h) => h.length === (n === 2 ? 6 : 4)))
  })
