// =================================================================================
// Choose cards for Bonsai bots using their own hand and public information. The
// game engine checks the resulting action before applying it.
// =================================================================================

import { advance, done, moves, next, offset, owner, rank } from './moves.js'

// =================================================================================
// Recognize ranks that can move a pawn out of the nest.
//
// @param r - Card rank from 1 to 13, or 0 for a Joker.
// =================================================================================
const opener = (r) => r === 0 || r === 1 || r === 13

// =================================================================================
// Treat the opposite seat as a teammate only in four-player games.
//
// @param g - Bot view containing the turn and player count.
// @param i - Zero-based seat to compare with the bot's seat.
// =================================================================================
const allied = (g, i) => i === g.turn || (g.n === 4 && i === next(g, g.turn, 2))

// =================================================================================
// Count forward steps between two track positions.
// Adding the track length handles moves that cross position zero.
//
// @param from - Starting track hole, numbered 0 through 67.
// @param to - Destination track hole, numbered 0 through 67.
// =================================================================================
const distance = (from, to) => (to - from + 68) % 68
const WIN = 10000

// =================================================================================
// Estimate a card's usefulness for a seat without knowing its other cards.
//
// @param g - Bot's view of the current board and turn.
// @param seat - Zero-based seat that might receive or keep the card.
// @param r - Rank to evaluate, using 0 for a Joker.
// =================================================================================
function usefulness(g, seat, r) {
  const view = { ...g, turn: seat }
  const first = owner(view) * 4
  const pieces = g.pawns.slice(first, first + 4)
  if (opener(r) && pieces.includes(-2) && !pieces.includes(-1))
    return pieces.every(

      // An opener is especially valuable when all four pawns are stuck in the nest.
      (p) => p === -2
    ) ? 50 : 26
  if (r === 4 && pieces.includes(-1)) return 44
  if (moves(view, r).next().done) return 0
  if (r === 7) return 24
  for (let id = first; id < first + 4; id++) {
    if (g.pawns[id] < -1 || g.pawns[id] >= 68) continue
    if (advance(view, g.pawns, id, r === 4 ? -4 : r, false)?.[id] >= 68) return 32
  }
  return r === 11 ? 19 : r === 4 ? 2 : r
}

// =================================================================================
// Choose passes one at a time, balancing what the recipient gains against the
// cost of giving up each card.
//
// @param g - Bot view with its own hand, board, seat and required pass count.
// =================================================================================
function exchange(g) {
  const target = next(g, g.turn, g.n === 4 ? 2 : 1)
  const remaining = g.hand.slice()
  const cards = []
  while (cards.length < g.exchange) {
    let best = -Infinity, index
    for (const [j, card] of remaining.entries()) {
      const r = rank(card)
      const spare = remaining.some(

        // Look for another copy of this rank or another way out of the nest.
        (c) => c !== card && (opener(r) ? opener(rank(c)) : rank(c) === r)
      )
      let keep = usefulness(g, g.turn, r)
      if (r === 4 && remaining.some(

        // Keep a four handy if a pawn could soon leave its start backward.
        (c) => opener(rank(c))
      )) keep = Math.max(keep, 20)
      const value = (g.n === 4 ? 1 : -1) * usefulness(g, target, r) - keep * (spare ? 0.3 : 0.85)
      if (value > best) {
        best = value
        index = j
      }
    }
    cards.push(...remaining.splice(index, 1))
  }
  return { cards }
}

// =================================================================================
// Count progress relative to each pawn's own start. Reward filling the deepest
// home holes first so the next pawn can enter without being blocked.
//
// @param base - First track hole after the pawn's start.
// @param pos - Pawn position code, including nest, start and home positions.
// =================================================================================
function progress(base, pos) {
  if (pos === -2) return 0
  if (pos === -1) return 24
  if (pos >= 68) return 126 + 5 * (pos - 68)
  return 25 + distance(base, pos)
}

// =================================================================================
// Estimate capture exposure from unseen ranks. Check the actual path so
// occupied starts, private home entrances and backward fours are respected.
//
// @param g - Bot view with public hand sizes, track offsets and unseen rank
//   estimates.
// @param p - Candidate board indexed by pawn ID.
// @param id - Pawn on the shared track whose exposure to capture is being
//   estimated.
// =================================================================================
function danger(g, p, id) {
  let risk = 0
  for (let j = 0; j < p.length; j++) {
    const seat = j >> 2
    if (allied(g, seat) || p[j] === -2 || p[j] >= 68) continue
    const partner = next(g, seat, 2)
    if (!g.counts[seat] && !(g.n === 4 && g.counts[partner] && done(p, partner))) continue
    const base = g.bases[seat]
    const d = p[j] === -1 ? distance(base, p[id]) + 1 : distance(p[j], p[id])
    let threats = 0
    if (d <= 13 && d !== 4 && d !== 7) threats += g.unseen[d]
    if (d <= 7) threats += g.unseen[7]
    if (threats && advance(g, p, j, d, true)?.[id] === -2) risk += threats
    if ((d === 64 || (p[j] === -1 && d === 65)) && g.unseen[4] &&
        advance(g, p, j, -4, false)?.[id] === -2) risk += g.unseen[4]
  }
  return Math.min(0.36, risk * 0.024)
}

// =================================================================================
// Rate a possible board from the bot's perspective, accounting for progress,
// captures, blocked starts and how close each side is to winning.
//
// @param g - Bot view with seat weights, threat estimates and risk tolerance.
// @param p - Candidate board indexed by pawn ID.
// =================================================================================
function score(g, p) {
  let total = 0
  for (let seat = 0; seat < g.n; seat++) {
    const friend = allied(g, seat)
    const base = g.bases[seat]
    let value = 0, home = 0, close = false
    for (let id = seat * 4; id < seat * 4 + 4; id++) {
      const pos = p[id]
      let points = progress(base, pos)
      if (pos >= 68) home++
      else if (pos >= 0) {
        if (points >= 80) close = true
        if (friend) points -= points * danger(g, p, id) * g.caution
      } else if (pos === -1) {
        for (let j = 0; j < p.length; j++) {
          if (p[j] >= 0 && p[j] < 68 && allied(g, j >> 2) !== friend &&
              p[j] !== base && distance(p[j], base) <= 7) points += 9
        }
      }
      value += points
    }
    const canFinish = g.n !== 4 || done(p, next(g, seat, 2))
    if (home === 4 && canFinish && friend) return WIN
    if (home === 3 && close && canFinish) value += 100
    if (home === 4) value += 35
    total += g.weights[seat] * value
  }
  return total
}

// =================================================================================
// Keep distinct outcomes only. Split sevens can reach the same board in
// many orders. Preserve the original path index for validation by act().
//
// @param g - Bot view with scoring estimates and a search deadline.
// @param pawns - Starting board for this stage of the search.
// @param hand - Card IDs still available to the bot.
// @param limit - Maximum number of high-scoring plays to keep.
// =================================================================================
function candidates(g, pawns, hand, limit) {
  const best = []
  const ranks = new Set()
  for (const card of hand) {
    const r = rank(card)
    if (ranks.has(r)) continue
    ranks.add(r)
    const seen = new Set()
    let path = -1
    for (const steps of moves(g, r, pawns)) {
      path++
      if (best.length && performance.now() >= g.deadline) return best
      const p = steps.at(-1).p
      if (r === 7) {
        const key = p.join(',')
        if (seen.has(key)) continue
        seen.add(key)
      }
      const value = score(g, p)
      const option = { card, path, p, value }
      if (value === WIN) return [option]
      if (best.length === limit && best.at(-1).value >= value) continue
      best.push(option)
      best.sort(

        // Keep the strongest boards first so the weakest can be dropped.
        (a, b) => b.value - a.value
      )
      if (best.length > limit) best.pop()
    }
  }
  return best
}

// =================================================================================
// Return an exchange, discard or legal path index. Cache estimates on the bot's
// view while comparing likely follow-up plays within a time limit.
//
// @param g - Bot's own hand and public game information. The search adds temporary
//   estimates and a deadline to this view.
// =================================================================================
export function decide(g) {
  if (g.exchange) return exchange(g)
  // Reserve part of the 10 ms target for act() to validate and replay the move.
  g.deadline = performance.now() + 8
  g.unseen = Array.from({ length: 14 },

    // Subtract public plays from the deck's four cards per rank and two Jokers.
    (_, r) => (r ? 4 : 2) - (g.played?.[r] ?? 0)
  )
  for (const card of g.hand) g.unseen[rank(card)]--
  g.bases = g.counts.map(

    // Cache the first track hole for each seat.
    (_, seat) => offset(g.n, seat)
  )
  const totals = g.bases.map(

    // Measure each seat's current progress to identify the leading opponent.
    (base, seat) =>
      g.pawns.slice(seat * 4, seat * 4 + 4).reduce(

        // Add this pawn's progress relative to its own start.
        (sum, pos) => sum + progress(base, pos), 0)
  )
  const leader = Math.max(...totals.filter(

    // Exclude the bot and its partner from the race for the opposing lead.
    (_, i) => !allied(g, i)
  ))
  g.weights = totals.map(

    // Give less weight to a trailing opponent in a three-player game.
    (v, i) => allied(g, i) ? 1 : g.n === 3 && v < leader ? -0.45 : -0.85
  )
  g.caution = leader > totals[g.turn] + 100 ? 0.5 : 1

  const options = candidates(g, g.pawns, g.hand, 6)
  if (!options.length) {
    const first = owner(g) * 4
    if (g.hand.length > 1 && g.pawns.slice(first, first + 4).every(

      // Check whether every controlled pawn is stranded in the nest.
      (v) => v === -2
    ))
      return { discardAll: true }
    const normal = g.hand.filter(rank)
    const cards = normal.length ? normal : g.hand
    return { card: cards.find(

      // Prefer discarding a card that cannot open a nest or split a move.
      (c) => !opener(rank(c)) && rank(c) !== 7
    ) ?? cards[0], path: 0 }
  }

  // Forecast two more plays from our hand, discounting the gains because
  // other players may disrupt the plan. Stop at the last complete comparison.
  let best = options[0]
  if (options.length > 1) {
    const plans = options.map(

      // Start a separate forecast for each move with a small random tie breaker.
      (move) => ({
        move, current: move, hand: g.hand, value: move.value + Math.random() * 0.5,
      })
    )
    for (const discount of [0.65, 0.35]) {
      for (const plan of plans) {
        if (!plan.current || plan.hand.length === 1) continue
        plan.hand = plan.hand.filter(

          // Remove the simulated play from the cards available for the next turn.
          (c) => c !== plan.current.card
        )
        const [follow] = candidates(g, plan.current.p, plan.hand, 1)
        if (performance.now() >= g.deadline) return { card: best.card, path: best.path }
        if (follow) plan.value += discount * (follow.value - plan.current.value)
        plan.current = follow?.value === WIN ? null : follow
      }
      best = plans.reduce(

        // Keep the plan with the greater discounted score.
        (a, b) => a.value > b.value ? a : b
      ).move
    }
  }
  return { card: best.card, path: best.path }
}
