// Bonsai rules engine. Start with start() and deal(), then follow choices() and act().
// The server owns the game state (g). A seat index (i) identifies the same player
// in hands and passes. Each seat owns four consecutive entries in g.pawns.
//
// Pawn positions
//   -2       nest
//   -1       the owner's starting block
//    0–67    shared clockwise track, 17 holes per side
//   68–71    the owner's private home lane
import { randomInt } from 'node:crypto'

import { next, rank, done, owner, advance, moves } from './moves.js'
import { decide } from './strategy.js'
export { rank, offset, owner } from './moves.js'

function shuffle() {
  const deck = Array.from({ length: 54 }, (_, i) => i)
  for (let i = 53; i; i--) {
    const j = randomInt(i + 1)
    ;[deck[i], deck[j]] = [deck[j], deck[i]]
  }
  return deck
}

export function start(n) {
  // The lowest rank in the cut deals first. A tie goes to the first matching seat.
  const cut = shuffle().slice(0, n).map(rank)
  const g = {
    n,
    dealer: cut.indexOf(Math.min(...cut)),
    pawns: Array(n * 4).fill(-2),
    deck: [],
    round: 0,
    history: [],
  }
  deal(g)
  return g
}

function deal(g) {
  // Rotate dealers when the deck runs short. Two players use the last six cards
  // for a final three-card hand without an exchange.
  if (g.deck.length < g.n * 4 && !(g.n === 2 && g.deck.length === 6)) {
    if (g.round) g.dealer = next(g, g.dealer)
    g.deck = shuffle()
    g.played = Array(14).fill(0)
  }
  const count = g.n === 2 ? Math.min(6, g.deck.length / 2) : g.deck.length === 54 ? 5 : 4

  // exchange is the number of cards each player must pass before play begins.
  g.exchange = count === 3 ? 0 : g.n === 2 ? 2 : 1
  g.hands = Array.from({ length: g.n }, () => g.deck.splice(0, count))
  g.passes = Array(g.n).fill(null)
  g.turn = next(g, g.dealer)
  g.round++
}

// Map each playable card ID to a list of paths. An empty path means a discard.
// Only offer discards when the entire hand is blocked, with Jokers last.
export function choices(g, i) {
  if (g.winner != null || g.exchange || i !== g.turn) return {}
  const hand = g.hands[i],
    result = {}
  for (const card of hand) {
    const paths = [...moves(g, rank(card))]
    if (paths.length) result[card] = paths
  }
  if (!Object.keys(result).length) {
    for (const c of hand) if (rank(c) || !hand.some(rank)) result[c] = [[]]
  }
  return result
}

export function canDiscardAll(options, hand) {
  const first = Object.values(options)[0]
  return hand.length > 1 && first?.[0]?.length === 0
}

// Trace only the chosen path, using the same landing and capture rules as
// validation. Durations in milliseconds also determine when the next bot plays.
function traceMove(g, card, steps) {
  const motion = []
  let before = g.pawns
  for (const { id, swap, steps: distance, p } of steps) {
    if (swap != null) motion.push({ id, swap, to: p[id], duration: 1600 })
    else if (!distance) motion.push({ id, to: -1, duration: 800 })
    else advance(g, before, id, distance, rank(card) === 7, motion)
    before = p
  }
  return motion
}

// Apply a submitted exchange, move or discard. Rebuild legal paths here so the
// browser only needs to send a card ID and a path index.
export function act(g, i, { cards, card, path, discardAll }) {
  if (g.winner != null) throw Error('Game over')
  if (g.exchange) {
    if (discardAll) throw Error('Exchange first')
    if (
      g.passes[i] ||
      !Array.isArray(cards) ||
      cards.length !== g.exchange ||
      new Set(cards).size !== cards.length ||
      !cards.every((c) => g.hands[i].includes(c))
    )
      throw Error('Choose cards to pass')
    g.passes[i] = cards

    // Exchange simultaneously. With three seats, the sender is two seats ahead
    // of the recipient. With four seats, that same offset selects the partner.
    if (g.passes.every(Boolean)) {
      g.hands = g.hands.map((h, j) =>
        h.filter((c) => !g.passes[j].includes(c)).concat(g.passes[next(g, j, g.n === 2 ? 1 : 2)])
      )
      g.exchange = 0
    }
    return
  }

  const options = choices(g, i)
  if (discardAll) {
    if (!canDiscardAll(options, g.hands[i])) throw Error('Cannot discard this hand')
    const discarded = g.hands[i].splice(0).sort((a, b) => Number(!rank(a)) - Number(!rank(b)))
    g.history.unshift({ i, card: discarded.at(-1), discarded, steps: [] })
  } else {
    const steps = options[card]?.[path]
    if (!Number.isInteger(path) || !g.hands[i]?.includes(card) || !Array.isArray(steps))
      throw Error('Invalid play')
    g.hands[i].splice(g.hands[i].indexOf(card), 1)
    const motion = traceMove(g, card, steps)
    if (steps.length) g.pawns = steps.at(-1).p
    g.history.unshift({ i, card, motion, steps: steps.map(({ p, ...s }) => s) })
  }

  // Older saved games start counting from the first play after upgrade.
  g.played ??= Array(14).fill(0)
  for (const c of g.history[0].discarded ?? [card]) g.played[rank(c)]++

  // Keep recent plays for the table. Skip empty hands until everyone needs a deal.
  g.playCount = (g.playCount ?? 0) + 1
  g.history.length = Math.min(g.history.length, 8)
  if (done(g.pawns, i) && (g.n !== 4 || done(g.pawns, next(g, i, 2)))) g.winner = i
  else if (!g.hands.some((h) => h.length)) deal(g)
  else {
    do {
      g.turn = next(g, g.turn)
    } while (!g.hands[g.turn].length)
  }
}

// The strategy sees public information and its own hand only. Validate its
// selection through the same entry point as a human move.
export function bot(g, i) {
  const action = decide({
    n: g.n,
    turn: i,
    pawns: g.pawns,
    hand: g.hands[i],
    counts: g.hands.map((h) => h.length),
    exchange: g.exchange,
    played: g.played,
  })
  act(g, i, action)
}
