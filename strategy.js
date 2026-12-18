import { advance, done, moves, next, offset, owner, rank } from './moves.js'

const opener = (r) => r === 0 || r === 1 || r === 13
const allied = (g, i) => i === g.turn || (g.n === 4 && i === next(g, g.turn, 2))
const distance = (from, to) => (to - from + 68) % 68
const WIN = 10000

// Estimate a card's usefulness for a seat without knowing its other cards.
function usefulness(g, seat, r) {
  const view = { ...g, turn: seat }
  const first = owner(view) * 4
  const pieces = g.pawns.slice(first, first + 4)
  if (opener(r) && pieces.includes(-2) && !pieces.includes(-1))
    return pieces.every((p) => p === -2) ? 50 : 26
  if (r === 4 && pieces.includes(-1)) return 44
  if (moves(view, r).next().done) return 0
  if (r === 7) return 24
  for (let id = first; id < first + 4; id++) {
    if (g.pawns[id] < -1 || g.pawns[id] >= 68) continue
    if (advance(view, g.pawns, id, r === 4 ? -4 : r, false)?.[id] >= 68) return 32
  }
  return r === 11 ? 19 : r === 4 ? 2 : r
}

function exchange(g) {
  const target = next(g, g.turn, g.n === 4 ? 2 : 1)
  const remaining = g.hand.slice()
  const cards = []
  while (cards.length < g.exchange) {
    let best = -Infinity, index
    for (const [j, card] of remaining.entries()) {
      const r = rank(card)
      const spare = remaining.some((c) => c !== card && (opener(r) ? opener(rank(c)) : rank(c) === r))
      let keep = usefulness(g, g.turn, r)
      if (r === 4 && remaining.some((c) => opener(rank(c)))) keep = Math.max(keep, 20)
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

// Count progress relative to each pawn's own start. Reward filling the deepest
// home holes first so the next pawn can enter without being blocked.
function progress(base, pos) {
  if (pos === -2) return 0
  if (pos === -1) return 24
  if (pos >= 68) return 126 + 5 * (pos - 68)
  return 25 + distance(base, pos)
}

// Estimate capture exposure from unseen ranks. Check the actual path so
// occupied starts, private home entrances and backward fours are respected.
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

// Keep distinct outcomes only. Split sevens can reach the same board in
// many orders. Preserve the original path index for validation by act().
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
      best.sort((a, b) => b.value - a.value)
      if (best.length > limit) best.pop()
    }
  }
  return best
}

export function decide(g) {
  if (g.exchange) return exchange(g)
  // Reserve part of the 10 ms target for act() to validate and replay the move.
  g.deadline = performance.now() + 8
  g.unseen = Array.from({ length: 14 }, (_, r) => (r ? 4 : 2) - (g.played?.[r] ?? 0))
  for (const card of g.hand) g.unseen[rank(card)]--
  g.bases = g.counts.map((_, seat) => offset(g.n, seat))
  const totals = g.bases.map((base, seat) =>
    g.pawns.slice(seat * 4, seat * 4 + 4).reduce((sum, pos) => sum + progress(base, pos), 0))
  const leader = Math.max(...totals.filter((_, i) => !allied(g, i)))
  g.weights = totals.map((v, i) => allied(g, i) ? 1 : g.n === 3 && v < leader ? -0.45 : -0.85)
  g.caution = leader > totals[g.turn] + 100 ? 0.5 : 1

  const options = candidates(g, g.pawns, g.hand, 6)
  if (!options.length) {
    const first = owner(g) * 4
    if (g.hand.length > 1 && g.pawns.slice(first, first + 4).every((v) => v === -2))
      return { discardAll: true }
    const normal = g.hand.filter(rank)
    const cards = normal.length ? normal : g.hand
    return { card: cards.find((c) => !opener(rank(c)) && rank(c) !== 7) ?? cards[0], path: 0 }
  }

  // Forecast two more plays from our hand, discounting the gains because
  // other players may disrupt the plan. Stop at the last complete comparison.
  let best = options[0]
  if (options.length > 1) {
    const plans = options.map((move) => ({
      move, current: move, hand: g.hand, value: move.value + Math.random() * 0.5,
    }))
    for (const discount of [0.65, 0.35]) {
      for (const plan of plans) {
        if (!plan.current || plan.hand.length === 1) continue
        plan.hand = plan.hand.filter((c) => c !== plan.current.card)
        const [follow] = candidates(g, plan.current.p, plan.hand, 1)
        if (performance.now() >= g.deadline) return { card: best.card, path: best.path }
        if (follow) plan.value += discount * (follow.value - plan.current.value)
        plan.current = follow?.value === WIN ? null : follow
      }
      best = plans.reduce((a, b) => a.value > b.value ? a : b).move
    }
  }
  return { card: best.card, path: best.path }
}
