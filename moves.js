// =================================================================================
// Define the shared board geometry and generate legal paths for both human and
// bot turns. Pawn positions use the numbering described in game.js.
// =================================================================================

// =================================================================================
// Card IDs 0–51 encode four suits of 13 ranks. Both Jokers (52 and 53) have rank 0.
//
// @param c - Card ID from 0 to 53, including both Jokers.
// =================================================================================
export const rank = (c) => (c >= 52 ? 0 : (c % 13) + 1)

// =================================================================================
// Count forward by seats, wrapping around the table.
//
// @param g - Game supplying the number of seats.
// @param i - Zero-based seat to count from.
// @param d - Number of seats to advance, defaulting to one.
// =================================================================================
export const next = (g, i, d = 1) => (i + d) % g.n

// =================================================================================
// The offset is the first hole past a start. Two players sit opposite each other.
//
// @param n - Number of seats at the table.
// @param i - Zero-based seat whose start anchors the track position.
// =================================================================================
export const offset = (n, i) => 17 * (n === 2 ? 2 * i : i)

// =================================================================================
// Check whether all four pawns belonging to a seat are home.
//
// @param p - Board positions indexed by pawn ID.
// @param i - Zero-based seat whose four pawns to check.
// =================================================================================
export const done = (p, i) => p.slice(i * 4, i * 4 + 4).every(

  // Positions starting at 68 are in the private home lane.
  (v) => v >= 68
)

// =================================================================================
// After filling home, a player controls the opposite seat’s pawns. Recheck this
// after each part of a seven because control can change during the move.
//
// @param g - Game supplying the current turn and player count.
// @param p - Board to inspect, defaulting to the live pawns. A split seven can
//   supply an intermediate board.
// =================================================================================
export function owner(g, p = g.pawns) {
  return g.n === 4 && done(p, g.turn) ? next(g, g.turn, 2) : g.turn
}

// =================================================================================
// Try a move on a copy of the board. Return undefined if any step is blocked.
// Append hop details to motion when the caller requests a replay.
// A start sits between two track holes. Each color has a private home lane.
//
// @param g - Game supplying the player count for start positions.
// @param p - Starting board, copied before moving any pawns.
// @param id - Index of the moving pawn in the board array.
// @param steps - Signed distance in holes. Negative values move backward.
// @param sweep - Whether to capture every pawn crossed, as a seven does.
// @param motion - Optional array to which each simulated hop is appended.
// =================================================================================
export function advance(g, p, id, steps, sweep, motion) {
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
      else if (pos % 17 === 0 && p.some(

        // Check whether a pawn on its start blocks entry to this side of the track.
        (v, k) => v === -1 && offset(g.n, k >> 2) === pos
      )) return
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
    motion?.push({ id, to: pos, hit, duration: hit == null ? 560 : 660 })
  }
  q[id] = pos
  return q
}

// =================================================================================
// Yield complete ways to play rank r. Each step stores the resulting pawn array
// in p so the client can preview a move before committing it.
//
// @param g - Game supplying the active seat and table layout.
// @param r - Rank to play, from 1 to 13 or 0 for a Joker.
// @param p - Starting positions, defaulting to the game's current board.
// @param left - Steps still available when splitting a seven, initially seven.
// @param used - Pawn IDs already moved during this seven, initially empty.
// =================================================================================
export function* moves(g, r, p = g.pawns, left = 7, used = []) {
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
