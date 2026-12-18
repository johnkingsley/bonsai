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

// Card IDs 0–51 encode four suits of 13 ranks. Both Jokers (52 and 53) have rank 0.
export const rank = (c) => (c >= 52 ? 0 : (c % 13) + 1)
const next = (g, i, d = 1) => (i + d) % g.n

// The offset is the first hole past a start. Two players sit opposite each other.
export const offset = (n, i) => 17 * (n === 2 ? 2 * i : i)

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
  }
  const count = g.n === 2 ? Math.min(6, g.deck.length / 2) : g.deck.length === 54 ? 5 : 4

  // exchange is the number of cards each player must pass before play begins.
  g.exchange = count === 3 ? 0 : g.n === 2 ? 2 : 1
  g.hands = Array.from({ length: g.n }, () => g.deck.splice(0, count))
  g.passes = Array(g.n).fill(null)
  g.turn = next(g, g.dealer)
  g.round++
}

const done = (p, i) => p.slice(i * 4, i * 4 + 4).every((v) => v >= 68)

// After filling home, a player controls the opposite seat’s pawns. Recheck this
// after each part of a seven because control can change during the move.
export function owner(g, p = g.pawns) {
  return g.n === 4 && done(p, g.turn) ? next(g, g.turn, 2) : g.turn
}

// Try a move on a copy of the board. Return undefined if any step is blocked.
// A start sits between two track holes. Each color has a private home lane.
function advance(g, p, id, steps, sweep, motion) {
  const color = id >> 2,
    base = offset(g.n, color)
  let pos = p[id]
  const q = p.slice()
  for (let s = 0; s < Math.abs(steps); s++) {
    if (pos >= 68) {
      if (steps < 0) return
      pos++
    } else if (pos === -1) pos = steps < 0 ? (base + 67) % 68 : base
    else if (steps < 0) {
      // A four can leave a start backward, but cannot cross a start from the track.
      if (pos % 17 === 0) return
      pos = (pos + 67) % 68
    } else {
      pos = (pos + 1) % 68
      if (pos === base) pos = 68
      else if (pos % 17 === 0 && p.some((v, k) => v === -1 && offset(g.n, k >> 2) === pos)) return
    }
    let hit
    if (pos >= 68) {
      // Home requires an exact fit with no jumping. Only this color uses its lane.
      if (pos > 71 || q.slice(color * 4, color * 4 + 4).includes(pos)) return
    } else if (sweep || s === Math.abs(steps) - 1) {
      // A seven sweeps every hole it crosses. Other cards capture only on landing.
      const occupant = q.indexOf(pos)
      if (occupant >= 0) {
        hit = occupant
        q[hit] = -2
      }
    }
    motion?.push({ id, to: pos, hit, duration: hit == null ? 380 : 660 })
  }
  q[id] = pos
  return q
}

// Yield complete ways to play rank r. Each step stores the resulting pawn array
// in p so the client can preview a move before committing it.
function* moves(g, r, p = g.pawns, left = 7, used = []) {
  const c = owner(g, p),
    first = c * 4

  // A Joker, Ace or King can bring one nested pawn out to an empty start.
  if ([0, 1, 13].includes(r)) {
    const own = p.slice(first, first + 4)
    if (!own.includes(-1) && own.includes(-2)) {
      const id = first + own.indexOf(-2),
        q = p.slice()
      q[id] = -1
      yield [{ id, steps: 0, p: q }]
    }
  }
  if (!r) return
  for (let id = first; id < first + 4; id++) {
    if (p[id] === -2 || used.includes(id)) continue

    // A Jack can also swap two different colors on the shared track.
    if (r === 11 && p[id] >= 0 && p[id] < 68) {
      for (const [swap, pos] of p.entries()) {
        if (swap >> 2 === c || pos < 0 || pos >= 68) continue
        const q = p.slice()
        q[swap] = p[id]
        q[id] = pos
        yield [{ id, swap, p: q }]
      }
    }
    if (r !== 7) {
      const steps = r === 4 ? -4 : r,
        q = advance(g, p, id, steps, false)
      if (q) yield [{ id, steps, p: q }]
    } else {
      for (let steps = left; steps > 0; steps--) {
        // Try each possible first distance. Recursion spends the remaining steps
        // on unused pawns. Only paths that spend all seven are yielded.
        const q = advance(g, p, id, steps, true)
        if (!q) continue
        const step = { id, steps, p: q }
        if (steps === left) yield [step]
        else {
          for (const tail of moves(g, r, q, left - steps, [...used, id])) {
            yield [step, ...tail]
          }
        }
      }
    }
  }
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

// Computer players use the same choices and validation as human players.
export function bot(g, i) {
  if (g.exchange) return act(g, i, { cards: g.hands[i].slice(0, g.exchange) })
  const options = choices(g, i)
  const first = owner(g) * 4
  if (
    canDiscardAll(options, g.hands[i]) &&
    g.pawns.slice(first, first + 4).every((v) => v === -2)
  ) {
    return act(g, i, { discardAll: true })
  }
  const entries = Object.entries(options)
  const [card, paths] = entries[randomInt(entries.length)]
  act(g, i, {
    card: +card,
    path: Math.max(
      0,
      paths.findIndex((p) => p[0]?.steps === 0 || p[0]?.swap == null)
    ),
  })
}
