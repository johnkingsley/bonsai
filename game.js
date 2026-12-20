// =================================================================================
// Bonsai rules engine. Start with start() and deal(), then follow choices() and act().
// The server owns the game state (g). A seat index (i) identifies the same player
// in hands and passes. Each seat owns four consecutive entries in g.pawns.
//
// Pawn positions
//   -2       nest
//   -1       the owner's starting block
//    0–67    shared clockwise track, 17 holes per side
//   68–71    the owner's private home lane
// =================================================================================

import { randomInt } from 'node:crypto'

import { next, rank, done, owner, advance, moves } from './moves.js'
import { decide } from './strategy.js'
export { rank, offset, owner } from './moves.js'

// =================================================================================
// Build a fresh 54-card deck and shuffle it by swapping each card with a random
// card at or below its index.
// =================================================================================
function shuffle() {
  const deck = Array.from({ length: 54 },

    // Use the index as a unique card ID so identical ranks remain distinct.
    (_, i) => i
  )
  for (let i = 53; i; i--) {
    const j = randomInt(i + 1)
    ;[deck[i], deck[j]] = [deck[j], deck[i]]
  }
  return deck
}

// =================================================================================
// Create a game for n seats, cut for the dealer and deal the opening hand.
//
// @param n - Number of players at the table, from two to four.
// =================================================================================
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

// =================================================================================
// Count deals after the current hand before the dealer changes. Two players
// get six cards each until the final three-card hand. At larger tables, every
// deal after the opener needs four cards per player and leftovers go unused.
//
// @param g - Game after a hand has been dealt. Only the seat count and number
//   of undealt cards are used.
// =================================================================================
export function dealsLeft(g) {
  return g.n === 2 ? Math.ceil(g.deck.length / 12) : Math.floor(g.deck.length / (4 * g.n))
}

// =================================================================================
// Refill the deck when needed and set up the next hand, exchange and turn in
// place.
//
// @param g - Game whose deck, hands, exchange and turn are updated for the new
//   round.
// =================================================================================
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
  g.hands = Array.from({ length: g.n },

    // Take the next group of cards off the deck for this seat.
    () => g.deck.splice(0, count)
  )
  g.passes = Array(g.n).fill(null)
  g.turn = next(g, g.dealer)
  g.round++
}

// =================================================================================
// Map each playable card ID to a list of paths. An empty path means a discard.
// Only offer discards when the entire hand is blocked, with Jokers last.
//
// @param g - Current game, including the board, hands and turn.
// @param i - Zero-based seat requesting legal plays.
// =================================================================================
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

// =================================================================================
// Allow a whole-hand discard only when multiple cards remain and the legal
// options contain only discards.
//
// @param options - Legal paths by card ID returned by choices for this seat.
// @param hand - Card IDs still in the player's hand.
// =================================================================================
export function canDiscardAll(options, hand) {
  const first = Object.values(options)[0]
  return hand.length > 1 && first?.[0]?.length === 0
}

// =================================================================================
// Trace only the chosen path, using the same landing and capture rules as
// validation. Durations in milliseconds also determine when the next bot plays.
//
// @param g - Game before the move, used to reconstruct each landing.
// @param card - Played card ID, which determines whether a seven sweeps the track.
// @param steps - Chosen path in play order, including each resulting board.
// =================================================================================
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

// =================================================================================
// Apply a submitted exchange, move or discard. Rebuild legal paths here so the
// browser only needs to send a card ID and a path index.
//
// @param g - Game to update after validating the action.
// @param i - Zero-based seat submitting the action.
// @param { cards, card, path, discardAll } - Pass cards as a list of IDs for an
//   exchange, supply a single card ID and its path index for a play, or set
//   discardAll to discard a blocked hand.
// =================================================================================
export function act(g, i, { cards, card, path, discardAll }) {
  if (g.winner != null) throw Error('Game over')
  if (g.exchange) {
    if (discardAll) throw Error('Exchange first')
    if (
      g.passes[i] ||
      !Array.isArray(cards) ||
      cards.length !== g.exchange ||
      new Set(cards).size !== cards.length ||
      !cards.every(

        // Check that the player holds each card offered for exchange.
        (c) => g.hands[i].includes(c)
      )
    )
      throw Error('Choose cards to pass')
    g.passes[i] = cards

    // Exchange simultaneously. With three seats, the sender is two seats ahead
    // of the recipient. With four seats, that same offset selects the partner.
    if (g.passes.every(Boolean)) {
      g.hands = g.hands.map(

        // Build each new hand from the cards kept and the incoming pass.
        (h, j) =>
          h.filter(

            // Keep cards this seat did not pass.
            (c) => !g.passes[j].includes(c)
          ).concat(g.passes[next(g, j, g.n === 2 ? 1 : 2)])
      )
      g.exchange = 0
    }
    return
  }

  const options = choices(g, i)
  if (discardAll) {
    if (!canDiscardAll(options, g.hands[i])) throw Error('Cannot discard this hand')
    const discarded = g.hands[i].splice(0).sort(

      // Put Jokers last so the final card shown follows the single-discard rule.
      (a, b) => Number(!rank(a)) - Number(!rank(b))
    )
    g.history.unshift({ i, card: discarded.at(-1), discarded, steps: [] })
  } else {
    const steps = options[card]?.[path]
    if (!Number.isInteger(path) || !g.hands[i]?.includes(card) || !Array.isArray(steps))
      throw Error('Invalid play')
    g.hands[i].splice(g.hands[i].indexOf(card), 1)
    const motion = traceMove(g, card, steps)
    if (steps.length) g.pawns = steps.at(-1).p
    g.history.unshift({ i, card, motion, steps: steps.map(

      // Omit intermediate board snapshots from the public history.
      ({ p, ...s }) => s
    ) })
  }

  // Older saved games start counting from the first play after upgrade.
  g.played ??= Array(14).fill(0)
  for (const c of g.history[0].discarded ?? [card]) g.played[rank(c)]++

  // Keep recent plays for the table. Skip empty hands until everyone needs a deal.
  g.playCount = (g.playCount ?? 0) + 1
  g.history.length = Math.min(g.history.length, 8)
  if (done(g.pawns, i) && (g.n !== 4 || done(g.pawns, next(g, i, 2)))) g.winner = i
  else if (!g.hands.some(

    // Check whether any seat still has cards before dealing again.
    (h) => h.length
  )) deal(g)
  else {
    do {
      g.turn = next(g, g.turn)
    } while (!g.hands[g.turn].length)
  }
}

// =================================================================================
// Build a separate snapshot for the strategy. Copy every array so planning
// cannot change the board, the hand or the counts before act validates a play.
// The played counts come from public plays and discards since the last shuffle.
//
// @param g - Server game containing both public and private information.
// @param i - Zero-based bot seat making an exchange or playing its turn.
// =================================================================================
export function botView(g, i) {
  return {
    n: g.n,
    turn: i,
    pawns: g.pawns.slice(),
    hand: g.hands[i].slice(),
    counts: g.hands.map(

      // Share the size of each hand with the strategy.
      (h) => h.length
    ),
    exchange: g.exchange,
    played: g.played?.slice(),
  }
}

// =================================================================================
// Submit the bot's choice through the same rules and validation as a human play.
//
// @param g - Game to update after the action passes validation.
// @param i - Zero-based bot seat making an exchange or playing its turn.
// =================================================================================
export function bot(g, i) {
  act(g, i, decide(botView(g, i)))
}
