// =================================================================================
// HTTP server and SQLite storage. The browser sends an operation (op) to /api.
// Each room contains the seats, host, revision and optional game state (r.g).
// Game rules live in game.js. Only view() prepares private game data for a player.
// =================================================================================

import { replayDuration } from './public/timing.js'
import { animals } from './public/avatars.js'
import { createServer } from 'node:http'
import { readFileSync, mkdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { guard, throttle, securityEvent, recordFailure } from './security.js'
import { configureTurn } from './turn.js'
import { start, act, choices, bot, canDiscardAll, dealsLeft } from './game.js'

// Storage and session helpers
const dir = process.env.DATA_DIR || 'data'
mkdirSync(dir, { recursive: true })
const db = new DatabaseSync(dir + '/bonsai.db')
db.exec(`
  PRAGMA busy_timeout=5000;
  PRAGMA journal_mode=WAL;

  CREATE TABLE IF NOT EXISTS users (
    email TEXT PRIMARY KEY,
    name TEXT,
    salt TEXT,
    hash BLOB
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    uid TEXT,
    expires INTEGER
  );

  CREATE TABLE IF NOT EXISTS registration_invites (
    email TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL,
    expires INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS rooms (
    code TEXT PRIMARY KEY,
    host TEXT,
    state TEXT
  );

  CREATE INDEX IF NOT EXISTS hosts ON rooms(host);
`)

// =================================================================================
// Prepare a SQLite statement for binding values at the point of use.
//
// @param sql - SQL statement with placeholders for values supplied at execution
//   time.
// =================================================================================
const query = (sql) => db.prepare(sql)
// Existing accounts and outstanding invitations receive the least privileged role.
for (const table of ['users', 'registration_invites']) {
  if (
    !query(`PRAGMA table_info(${table})`)
      .all()
      .some(

        // Check whether this table already has the role column before migrating it.
        (column) => column.name === 'role'
      )
  ) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN role TEXT NOT NULL DEFAULT 'team_lead'
      CHECK(role IN ('team_lead', 'admin'))`)
  }
}

// =================================================================================
// Generate a random 32-byte token as hexadecimal text.
// =================================================================================
const secret = () => randomBytes(32).toString('hex')

// =================================================================================
// Produce a stable SHA-256 digest for looking up a secret by its hash.
//
// @param value - Value to hash, such as an invitation token or recovery secret.
// =================================================================================
const digest = (value) => createHash('sha256').update(value).digest('hex')

// =================================================================================
// Identify occupied guest seats eligible for recovery by the host.
// Accounts use email addresses as IDs. Guests have random IDs.
//
// @param player - Seat record, possibly empty.
// @param host - User ID of the room host, who is excluded from guest recovery.
// =================================================================================
const guestSeat = (player, host) => player?.uid !== host && !!player?.uid && !player.uid.includes('@')

// =================================================================================
// Derive the password key asynchronously so other requests can continue.
//
// @param pass - Password supplied during registration or login.
// @param salt - Per-account salt used to derive the password key.
// =================================================================================
const key = (pass, salt) => promisify(scrypt)(pass, salt, 64)

// =================================================================================
// Normalize an account address and reject malformed or oversized input.
//
// @param value - Submitted email address before trimming and lowercasing.
// =================================================================================
function accountEmail(value) {
  check(typeof value === 'string', 'Enter a valid email address.')
  const email = value.trim().toLowerCase()
  check(
    email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),
    'Enter a valid email address.'
  )
  return email
}

// =================================================================================
// Admins can invite team leads. Only the server console can issue an admin invitation.
// Only the digest is stored. Reissuing for the same address replaces the old code.
//
// @param command - Operation to perform, either invite, invite-admin or revoke.
// @param address - Email address of the invitation recipient.
// @param site - Optional site URL for building a full link. Omit to return just
//   the invitation code when issuing one.
// =================================================================================
function manageInvite(command, address, site) {
  const email = accountEmail(address)
  if (command === 'revoke') {
    const result = query('DELETE FROM registration_invites WHERE email=?').run(email)
    return result.changes ? 'Invitation revoked.' : 'No pending invitation.'
  }

  check(!query('SELECT 1 FROM users WHERE email=?').get(email), 'Account already exists.')
  const token = randomBytes(24).toString('base64url')
  let invitation = token
  if (site) {
    const url = new URL(site)
    check(
      url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)),
      'Use an HTTPS site URL or local HTTP address.'
    )
    invitation = url.origin + '/#register=' + token
  }
  query(
    'INSERT OR REPLACE INTO registration_invites(email,token_hash,expires,role) VALUES(?,?,?,?)'
  ).run(
    email,
    digest(token),
    Date.now() + 7 * 86400000,
    command === 'invite-admin' ? 'admin' : 'team_lead'
  )
  return invitation
}

if (process.argv[2]) {
  try {
    const [, , command, address, site] = process.argv
    check(
      ['invite', 'invite-admin', 'revoke'].includes(command) && address,
      'Usage: node server.js invite|invite-admin EMAIL [SITE_URL] or node server.js revoke EMAIL'
    )
    console.log(manageInvite(command, address, site))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
  db.close()
  process.exit()
}

// Load the public files once at startup. Restart the server after editing them.
const files = {}
const adminPage = readFileSync('public/admin.html')
const adminScript = readFileSync('public/admin.js')
for (const [name, type] of Object.entries({
  'index.html': 'text/html',
  'tree.webp': 'image/webp',
  'style.css': 'text/css',
  'fireworks.js': 'text/javascript',
  'timing.js': 'text/javascript',
  'sounds.js': 'text/javascript',
  'counts.wav': 'audio/wav',
  'moves.wav': 'audio/wav',
  'captures.wav': 'audio/wav',
  'diagnostics.js': 'text/javascript',
  'ice.js': 'text/javascript',
  'voice.js': 'text/javascript',
  'avatars.js': 'text/javascript',
  'home-dance.wav': 'audio/wav',
  'app.js': 'text/javascript',
  'uqr.js': 'text/javascript',
  'logo.svg': 'image/svg+xml',
})) {
  files['/' + name] = [type, readFileSync('public/' + name)]
}

// =================================================================================
// Stop an invalid operation with a message that can be shown to the client.
//
// @param ok - Condition that must hold for processing to continue.
// @param msg - Client-facing message to use if the check fails.
// =================================================================================
function check(ok, msg) {
  if (!ok) throw Object.assign(Error(msg), { client: true })
}

// =================================================================================
// Validate the length of a display name or game title and trim surrounding space.
//
// @param v - Submitted player name or game title, up to 24 characters before
//   trimming.
// =================================================================================
function clean(v) {
  check(typeof v === 'string' && v.trim() && v.length <= 24, 'Enter a name up to 24 characters.')
  return v.trim()
}

// =================================================================================
// Persist the room as a single JSON snapshot.
// Every visible change increments the revision checked by polling clients.
//
// @param r - Room to persist. Its revision increases in place.
// =================================================================================
function save(r) {
  r.rev++
  query('INSERT OR REPLACE INTO rooms VALUES(?,?,?)').run(r.code, r.host, JSON.stringify(r))
}

// =================================================================================
// Load a room by code and restore missing seat and viewer data from older saves.
//
// @param code - Invitation code identifying the stored room.
// =================================================================================
function getRoom(code) {
  check(typeof code === 'string' && /^[a-f0-9]{14}$/.test(code), 'Game not found. Check your invite code.')
  const row = query('SELECT state FROM rooms WHERE code=?').get(code)
  check(row, 'Game not found. Check your invite code.')
  const room = JSON.parse(row.state)
  // Older waiting rooms only stored occupied seats.
  while (room.players.length < room.n) room.players.push(null)
  room.viewers ??= []
  // Older spectator hosts had no entry of their own.
  if (!room.g && ![...room.players, ...room.viewers].some(

    // Look for an existing host entry before adding a spectator.
    (p) => p?.uid === room.host
  )) {
    const name = query('SELECT name FROM users WHERE email=?').get(room.host)?.name || 'Host'
    room.viewers.push({ uid: room.host, name })
  }
  return room
}

// =================================================================================
// Require a future timestamp in milliseconds within the JavaScript date range.
//
// @param time - Proposed meeting time in milliseconds since the Unix epoch.
// =================================================================================
function meetingTime(time) {
  check(Number.isSafeInteger(time) && time > Date.now() && time < 8.64e15,
    'Choose a future date and time.')
  return time
}

// =================================================================================
// Apply the host's lobby edits and keep displaced human players as viewers.
// Seat and viewer indices are valid only for the revision the host edited.
//
// @param r - Lobby snapshot whose settings and participants may change in place.
// @param b - Host's requested changes to names, time, table size or seat
//   assignments.
// =================================================================================
function configure(r, b) {
  if (b.title !== undefined) r.name = clean(b.title)
  if (b.time !== undefined) {
    check(r.scheduled, 'Only scheduled games have a meeting time.')
    r.time = meetingTime(b.time)
  }
  if (b.name !== undefined) {
    const host = [...r.players, ...r.viewers].find(

      // Find the host in either list before renaming them.
      (p) => p?.uid === r.host
    )
    host.name = clean(b.name)
  }
  const before = r.players.slice()
  if (b.n !== undefined) {
    check([2, 3, 4].includes(b.n), 'Select 2–4 players.')
    for (const p of r.players.splice(b.n)) {
      if (p && !p.bot) r.viewers.push(p)
    }
    r.n = b.n
    while (r.players.length < r.n) r.players.push(null)
  } else if (b.seat !== undefined) {
    const { seat, role, index } = b
    check(Number.isInteger(seat) && seat >= 0 && seat < r.n, 'Choose a seat.')
    const previous = r.players[seat]
    if (role === 'player') {
      check(Number.isInteger(index) && r.players[index]?.uid, 'Choose a player.')
      r.players[seat] = r.players[index]
      r.players[index] = previous
    } else {
      if (role === 'viewer') {
        check(Number.isInteger(index) && r.viewers[index], 'Choose a viewer.')
        r.players[seat] = r.viewers.splice(index, 1)[0]
      } else {
        check(role === 'bot' || role === 'open', 'Choose a player, bot or open seat.')
        r.players[seat] = role === 'bot' ? { bot: true } : null
      }
      if (previous && !previous.bot) r.viewers.push(previous)
    }
  }
  const people = [...r.players, ...r.viewers].filter(

    // Collect human participants across both seats and the audience.
    (p) => p?.uid
  )
  const names = new Set(people.map(

    // Use display names as keys to detect duplicates.
    (p) => p.name
  ))
  check(names.size === people.length, 'That name is taken.')
  // A viewer with a bot's usual name must not block the host from adding it.
  r.players.forEach(

    // Give each bot a seat-specific name and add a number when a human already uses
    // it.
    (p, i) => {
      if (!p?.bot) return
      const name = ['Aki', 'Sora', 'Ren', 'Hana'][i]
      p.name = name + ' (bot)'
      for (let n = 2; names.has(p.name); n++) p.name = name + ' ' + n + ' (bot)'
    }
  )
  // Recovery links belong to the original seat. Audio follows the person.
  before.forEach(

    // Invalidate the old recovery link when a person changes seats.
    (p, i) => {
      if (p && p !== r.players[i]) delete p.recovery
    }
  )
}

// =================================================================================
// Find a participant by identity, including hosts of older rooms who watch.
//
// @param r - Room whose seats, viewers and host to search.
// @param uid - Account or guest ID to find, if signed in.
// =================================================================================
function member(r, uid) {
  if (!uid) return
  return r.players.find(

    // Check occupied seats for the current identity.
    (p) => p?.uid === uid
  ) ?? r.viewers.find(

    // Check spectators if the participant has no seat.
    (p) => p.uid === uid
  ) ??
    (uid === r.host ? { name: 'Host' } : undefined)
}

// =================================================================================
// Build a compact listing of the room, occupancy and game status.
//
// @param { code, name, time, n, players, g } - Room fields for the listing. Code
//   and name identify the game, time gives its timestamp, n is capacity, players
//   holds the seats and g is the optional game state.
// =================================================================================
function summary({ code, name, time, n, players, g }) {
  return {
    code,
    name,
    time,
    n,
    count: players.filter(Boolean).length,
    status: g?.winner != null ? 'Finished' : g ? 'Playing' : 'Waiting',
  }
}

// Visible tabs poll every 1.1 seconds. Keep presence separate from game revisions
// so arrivals and departures never interrupt a move or require a database write.
const presence = new Map()
const reactions = new Map()
const playerWindow = 15000
const viewerWindow = 10000
setInterval(

  // Remove inactive participants from presence tracking and drop empty rooms.
  () => {
    const now = Date.now()
    for (const [key, reaction] of reactions) {
      if (reaction.until <= now) reactions.delete(key)
    }
    for (const [code, people] of presence) {
      for (const [uid, seen] of people) {
        if (seen <= now - playerWindow) people.delete(uid)
      }
      if (!people.size) presence.delete(code)
    }
  }, 10000).unref()

// =================================================================================
// Send only the requesting player’s hand and legal moves. The deck, other hands
// and private exchange selections stay on the server.
//
// @param r - Current room with its private server state.
// @param uid - Identity requesting the view, which determines what may be shown.
// @param rev - Optional last revision seen by the browser. A match allows a
//   shorter response.
// =================================================================================
function view(r, uid, rev) {
  const me = r.players.findIndex(

    // Locate the requesting player's seat or return -1 for an observer.
    (x) => x?.uid === uid
  )
  const viewer = r.viewers.findIndex(

    // Find the viewer's position in the lobby list.
    (p) => p.uid === uid
  )
  const now = Date.now()
  if (viewer >= 0 || (me >= 0 && r.g && r.g.winner == null)) {
    if (!presence.has(r.code)) presence.set(r.code, new Map())
    presence.get(r.code).set(uid, now)
  }
  const result = {}
  if (r.g && (me >= 0 || viewer >= 0)) {
    const seen = presence.get(r.code)
    result.activeViewers = r.viewers.filter(

      // Include only spectators who polled within the viewer activity window.
      (p) => seen?.get(p.uid) > now - viewerWindow
    )
      .map(

        // Share only public artwork and the remaining reaction time, never session IDs.
        (p) => {
          const reaction = reactions.get(r.code + ':' + p.uid)
          const item = { name: p.name, self: p.uid === uid, avatar: p.avatar ?? 0 }
          if (reaction?.until > now) {
            item.reaction = reaction.kind
            item.remaining = reaction.until - now
          }
          return item
        }
      )
  }
  if (rev === r.rev) return { same: true, ...result }
  const room = {
    ...summary(r),
    ...result,
    me,
    rev: r.rev,
    host: uid === r.host,
    players: r.players.map(

      // Preserve open seats as null while exposing only each player's display name.
      (x) => x?.name ?? null
    ),
  }
  room.joined = me >= 0 || viewer >= 0 || room.host
  // Invitation previews identify the creator by their room display name only.
  if (!room.joined) room.creatorName = member(r, r.host).name
  if (room.joined) {
    room.selfName = member(r, uid)?.name
    room.avatars = r.players.map(

      // Keep legacy games playable and reserve the robot for server-controlled seats.
      (p, i) => p?.bot ? 'robot' : p?.avatar ?? (r.g ? i : null)
    )
  }
  if (!r.g && room.joined) {
    room.viewerAvatars = r.viewers.map(

      // An unassigned viewer still needs an explicit choice if seated.
      (p) => p.avatar ?? null
    )
    room.scheduled = r.scheduled
    room.bots = r.players.map(

      // Identify computer seats for the host's lobby controls.
      (p) => !!p?.bot
    )
    room.viewer = viewer
    room.viewers = r.viewers.map(

      // List viewers by name without exposing their account identifiers.
      (p) => p.name
    )
  }
  if (room.host && r.g?.winner == null) room.recoverable = r.players.map(

    // Tell the host which seats can receive a private recovery link.
    (p) => guestSeat(p, r.host)
  )
  if (r.g && room.joined) {
    // Keep new server-only fields private unless explicitly added here.
    const { n, dealer, pawns, round, history, exchange, turn, winner, playCount, hands, passes } = r.g
    const options = me >= 0 ? choices(r.g, me) : {}
    const hand = hands[me] ?? []
    room.game = {
      n, dealer, pawns, round, history, exchange, turn, winner, playCount,
      dealsLeft: dealsLeft(r.g),
      counts: hands.map(

        // Report hand sizes without revealing other players' cards.
        (h) => h.length
      ),
      passed: passes.map(Boolean),
      hand,
      options,
      canDiscardAll: canDiscardAll(options, hand),
    }
  }
  return room
}

// =================================================================================
// Resolve computer exchanges immediately. Return true if a bot should play next.
//
// @param r - Room whose pending bot exchanges may be applied in place.
// =================================================================================
function bots(r) {
  const g = r.g
  if (!g || g.winner != null) return false
  if (g.exchange) {
    r.players.forEach(

      // Submit each bot's pass once while the table waits for exchanges.
      (p, i) => {
        if (p.bot && !g.passes[i]) bot(g, i)
      }
    )
  }
  return !g.exchange && r.players[g.turn].bot
}

// Schedule one move at a time per room so people can follow computer turns.
const pending = new Set()

// =================================================================================
// Wait for playback before running the next bot. Track pending rooms to avoid
// scheduling two moves for the same turn.
//
// @param r - Room to check for bot exchanges and a possible computer turn.
// =================================================================================
function queue(r) {
  if (pending.has(r.code) || !bots(r)) return
  pending.add(r.code)
  const motion = r.g.history[0]?.motion ?? []
  const playback = replayDuration(motion)
  setTimeout(

    // Reload the room after the delay, recheck whose turn it is and save the bot's
    // move.
    () => {
      pending.delete(r.code)
      const current = getRoom(r.code)
      if (!bots(current)) return
      bot(current.g, current.g.turn)
      current.lastMove = Date.now()
      queue(current)
      save(current)
    }, 1100 + playback)
}

// Resume any pending computer turns after a server restart.
for (const row of query(
  "SELECT state FROM rooms WHERE json_extract(state,'$.g.turn') IS NOT NULL AND json_extract(state,'$.g.winner') IS NULL"
).all())
  queue(JSON.parse(row.state))

setInterval(

  // Purge expired sessions and unused invitations from SQLite.
  () => {
    query('DELETE FROM sessions WHERE expires<?').run(Date.now())
    query('DELETE FROM registration_invites WHERE expires<=?').run(Date.now())
  }, 60000).unref()

// =================================================================================
// Bind a borrowed browser tab's guest key to one room for session lookup.
//
// @param code - Room code restricting the session to one game.
// @param key - Random guest key supplied by the borrowed tab.
// =================================================================================
const guestToken = (code, key) => 'guest:' + digest(code + ':' + key)

// =================================================================================
// Look up the unexpired account or guest session named by the cookie.
//
// @param req - Incoming request carrying the optional Bonsai session cookie.
// =================================================================================
function sessionFor(req) {
  const token = req.headers.cookie?.match(/(?:^|; *)bonsai=([a-f0-9]{64})(?:;|$)/)?.[1]
  const session =
    token && query('SELECT uid FROM sessions WHERE token=? AND expires>?').get(token, Date.now())
  return { token, uid: session?.uid }
}

// =================================================================================
// Look up the current role on every protected request, including existing sessions.
//
// @param uid - Current identity whose stored role must grant administrator access.
// =================================================================================
function requireAdmin(uid) {
  if (!uid || !query("SELECT 1 FROM users WHERE email=? AND role='admin'").get(uid)) {
    throw Object.assign(Error('Administrator access required.'), { client: true, status: 403 })
  }
}

// =================================================================================
// Authorize administrative changes and build the requested account directory or
// activity overview.
//
// @param uid - Identity requesting access to the administration tools.
// @param b - Request containing the admin operation and its fields or filters.
// =================================================================================
function administration(uid, b) {
  requireAdmin(uid)
  if (b.op === 'adminInvite') return { invite: manageInvite('invite', b.email) }
  if (b.op === 'adminRevoke') return { message: manageInvite('revoke', b.email) }
  if (b.op === 'adminEdit') {
    const email = accountEmail(b.email)
    check(['admin', 'team_lead'].includes(b.role), 'Choose a valid role.')
    // The conditional update keeps the final administrator even with simultaneous edits.
    const result = query(`UPDATE users SET name=?, role=? WHERE email=? AND
      (role!='admin' OR ?='admin' OR (SELECT count(*) FROM users WHERE role='admin')>1)`).run(
      clean(b.name),
      b.role,
      email,
      b.role
    )
    check(result.changes, 'Keep at least one admin. Refresh if this account changed.')
    return { lostAccess: email === uid && b.role !== 'admin' }
  }
  check(b.op === 'adminList', 'Unknown admin action.')
  const users = b.statsOnly ? [] : query('SELECT email,name,role FROM users ORDER BY name COLLATE NOCASE,email').all()
  const accounts = new Map(users.map(

    // Index users by email so scheduled games can be attached to each participant.
    (user) => [user.email, { ...user, games: [] }]
  ))
  const stats = { playing: 0, active: 0, inactive: 0, waiting: 0, upcoming: 0, finished: 0 }
  const games = []
  const playersOnline = new Set()
  const viewersOnline = new Set()
  const now = Date.now()
  // Project only schedule details. Never return seat credentials, room codes or cards.
  for (const { state } of query('SELECT state FROM rooms').iterate()) {
    const room = JSON.parse(state)
    const { name, time, status, count, n } = summary(room)
    // Count each game once, including instant games and tables with bots.
    if (status === 'Playing') {
      const seen = presence.get(room.code)
      const players = room.players.filter(

        // Count recently active human players, excluding bots and empty seats.
        p => p && !p.bot && seen?.get(p.uid) > now - playerWindow
      )
      const viewers = (room.viewers ?? []).filter(

        // Count spectators who recently checked this room.
        p => seen?.get(p.uid) > now - viewerWindow
      )
      for (const p of players) playersOnline.add(p.uid)
      for (const p of viewers) viewersOnline.add(p.uid)
      stats.playing++
      const botTurn = pending.has(room.code)
      const active = players.length > 0 || botTurn
      if (active) stats.active++
      else stats.inactive++
      games.push({
        name, time, active, botTurn,
        players: players.length, viewers: viewers.length, lastMove: room.lastMove ?? null,
      })
    } else if (status === 'Finished') stats.finished++
    else if (room.scheduled !== false && time > now) stats.upcoming++
    else stats.waiting++

    if (b.statsOnly || room.scheduled === false || (room.scheduled == null && room.players.some(

      // Recognize older practice rooms by their bot seats when the schedule flag is
      // missing.
      (p) => p?.bot
    ))) continue
    for (const player of [...room.players, ...(room.viewers ?? [])]) {
      if (!player) continue
      accounts.get(player.uid)?.games.push({
        name,
        time,
        status,
        count,
        n,
        host: room.host === player.uid,
        legacy: room.scheduled == null,
      })
    }
  }
  stats.playersOnline = playersOnline.size
  stats.viewersOnline = viewersOnline.size
  if (b.statsOnly) return { stats, games }
  const invitations = query(
    'SELECT email,role,expires FROM registration_invites WHERE expires>? ORDER BY expires'
  ).all(Date.now())
  return { me: uid, users: [...accounts.values()], invitations, stats, games }
}

// Chat is delivered by room polls without changing the revision of a move.
const chats = new Map()
setInterval(

  // Release a room's chat buffer once even the newest message has expired.
  () => {
    for (const [code, messages] of chats) {
      if (messages.at(-1).expires <= Date.now()) chats.delete(code)
    }
  }, 10000).unref()

// =================================================================================
// Return messages still visible in this room that follow the client's last ID.
//
// @param code - Room code selecting the message buffer.
// @param after - Last message ID received by the client.
// =================================================================================
function recentChat(code, after) {
  return (chats.get(code) || []).filter(

    // Skip expired messages and those already delivered.
    (m) => m.id > after && m.expires > Date.now()
  )
}

// Voice is ephemeral. Keep one connection per participant, separate from game revisions.
// Each browser sees only descriptions addressed to its current connection.
const calls = new Map()
const turn = configureTurn(process.env)
const iceServers = JSON.parse(process.env.ICE_SERVERS || '[{"urls":"stun:stun.l.google.com:19302"}]')

// =================================================================================
// Remove expired voice participants and discard calls with nobody left.
// =================================================================================
function expireCalls() {
  for (const [code, call] of calls) {
    for (const [uid, peer] of call) {
      if (peer.expires <= Date.now()) call.delete(uid)
    }
    if (!call.size) calls.delete(code)
  }
}
setInterval(expireCalls, 5000).unref()

// =================================================================================
// Manage one participant's voice session, relay WebRTC descriptions to the
// intended peer and return the current participants and relay settings.
//
// @param r - Room containing the call.
// @param uid - Account or guest ID identifying the participant.
// @param name - Display name to share with other participants.
// @param b - Voice request with session, microphone, signaling or relay renewal
//   details.
// =================================================================================
function voice(r, uid, name, b) {
  const call = calls.get(r.code) || new Map()
  let self = call.get(uid)
  if (b.join) {
    self = { id: secret(), signals: new Map() }
    call.set(uid, self)
    calls.set(r.code, call)
  } else if (!self || self.id !== b.id || self.expires <= Date.now()) return { ended: true }
  if (b.leave) {
    call.delete(uid)
    return {}
  }
  self.expires = Date.now() + 20000
  self.name = name
  self.mic = b.mic === true
  if (b.signal) {
    const { to, ...description } = b.signal
    for (const peer of call.values()) {
      if (peer.id === to && peer !== self) peer.signals.set(uid, { from: self.id, ...description })
    }
  }
  const peers = []
  for (const [other, peer] of call) {
    if (peer === self || peer.expires <= Date.now()) continue
    const signal = self.signals.get(other)
    peers.push({
      name: peer.name, id: peer.id, mic: peer.mic,
      signal: signal?.from === peer.id ? signal : undefined,
    })
  }
  const result = { id: self.id, peers }
  if (!turn) return { ...result, iceServers: b.join ? iceServers : undefined }
  if (peers.length) Object.assign(result, turn(uid, self, b.turnExpires))
  return result
}

// The browser also sends room context with account and navigation requests.
// Keep identity, ownership and game state out of the accepted action fields.
const actionFields = {
  home: [],
  register: ['email', 'password', 'invite', 'name'],
  login: ['email', 'password'],
  logout: [],
  adminList: ['statsOnly'],
  adminInvite: ['email'],
  adminRevoke: ['email'],
  adminEdit: ['email', 'name', 'role'],
  create: ['time'],
  invitation: [],
  view: ['after'],
  join: ['name', 'asGuest', 'asAccount'],
  configure: ['title', 'name', 'time', 'n', 'seat', 'role', 'index'],
  avatar: ['avatar'],
  react: ['kind'],
  start: [],
  play: ['cards', 'round', 'card', 'path', 'discardAll'],
  chat: ['text', 'after'],
  recovery: ['seat'],
  recover: ['seat', 'key'],
  voice: ['join', 'leave', 'id', 'turnExpires', 'mic', 'signal'],
}

// =================================================================================
// Check request fields before changing a session, room or call. The handlers
// still check membership, current room state and the legality of each action.
//
// @param b - Parsed JSON request with a string operation name.
// =================================================================================
function validateAction(b) {
  const invalid = 'Invalid request.'
  check(Object.hasOwn(actionFields, b.op), 'Unknown action.')
  for (const field of Object.keys(b)) {
    check(['op', 'code', 'rev', 'guestKey'].includes(field) || actionFields[b.op].includes(field), invalid)
  }
  for (const field of ['rev', 'after', 'round', 'turnExpires', 'index', 'seat', 'path']) {
    if (b[field] !== undefined) check(Number.isSafeInteger(b[field]) && b[field] >= 0, invalid)
  }
  for (const field of ['asGuest', 'asAccount', 'discardAll', 'statsOnly', 'join', 'leave', 'mic']) {
    if (b[field] !== undefined) check(typeof b[field] === 'boolean', invalid)
  }
  if (b.time !== undefined) check(Number.isSafeInteger(b.time), 'Choose a future date and time.')
  if (b.op === 'avatar') check(Number.isInteger(b.avatar) && b.avatar >= 0 && b.avatar < animals.length, invalid)
  if (b.op === 'react') check(['sad', 'dance'].includes(b.kind), invalid)
  if (b.op === 'join') check(!(b.asGuest && b.asAccount), invalid)
  if (b.op === 'configure') {
    if (b.seat === undefined) check(b.role === undefined && b.index === undefined, invalid)
    else check(b.n === undefined && (b.index !== undefined) === ['player', 'viewer'].includes(b.role), invalid)
  }
  if (b.op === 'recover') check(typeof b.key === 'string' && /^[a-f0-9]{64}$/.test(b.key), invalid)
  if (b.op === 'play') {
    // A pass, a whole-hand discard and a single play are mutually exclusive.
    if (b.discardAll) {
      check(b.cards === undefined && b.card === undefined && b.path === undefined, invalid)
    } else if (b.cards !== undefined) {
      check(b.card === undefined && b.path === undefined, invalid)
      check(Array.isArray(b.cards) && [1, 2].includes(b.cards.length), invalid)
    } else check(b.path !== undefined, invalid)
    for (const id of b.cards ?? (b.discardAll ? [] : [b.card])) {
      check(Number.isInteger(id) && id >= 0 && id < 54, invalid)
    }
  }
  if (b.op === 'voice') {
    if (b.join) check(!b.leave && b.id === undefined, invalid)
    else check(typeof b.id === 'string' && /^[a-f0-9]{64}$/.test(b.id), invalid)
    if (b.signal !== undefined) {
      check(!b.join && !b.leave && b.signal && typeof b.signal === 'object', invalid)
      const { to, sdp, round, candidates } = b.signal
      for (const key of Object.keys(b.signal)) {
        if (['to', 'sdp', 'round', 'candidates'].includes(key)) continue
        if (key === 'mode') {
          check(['udp', 'tcp', 'tls'].includes(b.signal.mode), invalid)
          continue
        }
        check(['relay', 'failed', 'complete', 'quota'].includes(key) && typeof b.signal[key] === 'boolean', invalid)
      }
      if (candidates !== undefined) {
        check(Array.isArray(candidates) && candidates.length <= 64, invalid)
        for (const line of candidates) {
          check(typeof line === 'string' && line.length <= 1024 && /^candidate:[ -~]+$/.test(line), invalid)
        }
      }
      check(typeof to === 'string' && /^[a-f0-9]{64}$/.test(to) &&
        typeof sdp === 'string' && sdp.length > 0 &&
        typeof round === 'string' && round.length > 0 && round.length <= 64, 'Invalid audio description.')
    }
  }
}

// =================================================================================
// Dispatch API operations and apply the access checks for each action.
// Resolve the session cookie before handling accounts, rooms or game actions.
//
// @param b - Parsed request body containing the operation and its arguments.
// @param req - HTTP request carrying the session and verified client address.
// @param res - HTTP response used to set cookies and security headers.
// =================================================================================
async function api(b, req, res) {
  const op = b.op
  req.operation = op
  let { token, uid } = sessionFor(req)
  // A borrowed tab uses a separate room-scoped session. Never fall back to
  // the account cookie if that session expires or the code is wrong.
  if (b.guestKey !== undefined) {
    check(['view', 'chat', 'voice', 'play'].includes(b.op), 'Guest action unavailable.')
    check(typeof b.code === 'string' && /^[a-f0-9]{14}$/.test(b.code), 'Invalid guest session.')
    check(typeof b.guestKey === 'string' && /^[a-f0-9]{64}$/.test(b.guestKey), 'Invalid guest session.')
    uid = query('SELECT uid FROM sessions WHERE token=? AND expires>?')
      .get(guestToken(b.code, b.guestKey), Date.now())?.uid
    check(uid, 'Guest session expired. Open the invitation again.')
  }

  // Replace the previous session and set the browser cookie for this identity.
  function login(id) {
    const t = secret()
    if (token) query('DELETE FROM sessions WHERE token=?').run(token)
    query('INSERT INTO sessions VALUES(?,?,?)').run(t, id, Date.now() + 90 * 86400000)
    res.setHeader(
      'Set-Cookie',
      'bonsai=' +
        t +
        '; Path=/; HttpOnly; SameSite=Lax; Max-Age=7776000' +
        (process.env.SECURE_COOKIE === '1' ? '; Secure' : '')
    )
    uid = id
  }

  // Account registration, sign-in and guest sessions
  throttle(req.clientIP, op, !uid)
  validateAction(b)
  if (op === 'voice') {
    const room = getRoom(b.code)
    const participant = member(room, uid)
    check(participant, 'Join the table to use voice chat.')
    return voice(room, uid, participant.name, b)
  }
  if (typeof op === 'string' && op.startsWith('admin')) {
    const result = administration(uid, b)
    if (op !== 'adminList') securityEvent(req, res, 'admin_change')
    return result
  }
  if (op === 'logout') {
    login(secret())
    return {}
  }
  if (op === 'register' || op === 'login') {
    const email = accountEmail(b.email)
    check(
      typeof b.password === 'string' && b.password.length >= 8 && b.password.length <= 256,
      'Use 8–256 characters for your password.'
    )
    const inviteError = 'Use a valid, unexpired account invitation and the invited email address.'
    let inviteHash
    if (op === 'register') {
      check(typeof b.invite === 'string' && /^[\w-]{32}$/.test(b.invite), inviteError)
      inviteHash = digest(b.invite)
      check(
        query(
          'SELECT 1 FROM registration_invites WHERE email=? AND token_hash=? AND expires>?'
        ).get(email, inviteHash, Date.now()),
        inviteError
      )
    }
    const row = query('SELECT * FROM users WHERE email=?').get(email)
    const salt = row?.salt || secret(),
      hash = await key(b.password, salt)
    if (op === 'register') {
      // Recheck after asynchronous hashing. Both writes must succeed together.
      const name = clean(b.name)
      db.exec('BEGIN IMMEDIATE')
      try {
        const invitation = query(
          'DELETE FROM registration_invites WHERE email=? AND token_hash=? AND expires>? RETURNING role'
        ).get(email, inviteHash, Date.now())
        check(invitation, inviteError)
        check(
          query('INSERT OR IGNORE INTO users(email,name,salt,hash,role) VALUES(?,?,?,?,?)').run(
            email,
            name,
            salt,
            hash,
            invitation.role
          ).changes,
          'Email already registered. Sign in instead.'
        )
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    } else check(row && timingSafeEqual(row.hash, hash), 'Incorrect email or password.')
    securityEvent(req, res, op === 'login' ? 'login_success' : 'registration_success')
    login(email)
  }
  const user = uid && query('SELECT name,role FROM users WHERE email=?').get(uid)

  if (['create', 'configure', 'start'].includes(op) && !user) {
    throw Object.assign(Error('Sign in to host a game.'), { client: true, status: 401 })
  }
  // Hosts can resume even when they are watching.
  if (['home', 'register', 'login'].includes(op)) {
    if (!uid) login(secret())
    const rooms = query(`SELECT state FROM rooms WHERE host=? OR EXISTS (
    SELECT 1 FROM json_each(rooms.state,'$.players') AS player
    WHERE json_extract(player.value,'$.uid')=?
  ) OR EXISTS (
    SELECT 1 FROM json_each(rooms.state,'$.viewers') AS viewer
    WHERE json_extract(viewer.value,'$.uid')=?
  ) ORDER BY rowid DESC`)
      .all(uid, uid, uid)
      .map(

        // Convert each saved room into a listing for the home page.
        (x) => summary(JSON.parse(x.state))
      )
    return { user, rooms }
  }

  if (op === 'create') {
    const r = {
      code: randomBytes(7).toString('hex'),
      host: uid,
      name: 'Bonsai night',
      time: b.time == null ? Date.now() : meetingTime(b.time),
      scheduled: b.time != null,
      n: 4,
      rev: 0,
      players: [{ uid, name: user.name }, null, null, null],
      viewers: [],
    }
    save(r)
    return view(r, uid)
  }

  // Operations on an existing room
  const r = getRoom(b.code)
  if (op === 'invitation') return { name: r.name, code: r.code }
  // A new visitor needs a distinct identity for seat comparisons. Persist it
  // only after the requested view, join or recovery has been accepted.
  const visitor = !uid
  if (visitor) {
    check(['view', 'join', 'recover'].includes(op), 'Join the table first.')
    uid = secret()
  }
  const me = r.players.findIndex(

    // Find the caller's seat before processing a room action.
    (x) => x?.uid === uid
  )
  const participant = member(r, uid)
  if (op === 'view') {
    const result = view(r, uid, b.rev)
    if (visitor) login(uid)
    if (participant && Number.isSafeInteger(b.after)) result.chat = recentChat(r.code, b.after)
    return result
  }
  if (op === 'react') {
    check(participant && me < 0 && r.g && r.g.winner == null, 'Only viewers can react during play.')
    reactions.set(r.code + ':' + uid, { kind: b.kind, until: Date.now() + 5000 })
    return view(r, uid, b.rev)
  }
  if (op === 'avatar') {
    check(participant && !r.g, 'Choose your avatar before the game starts.')
    participant.avatar = b.avatar
    save(r)
    return view(r, uid, b.rev)
  }
  if (op === 'chat') {
    check(participant, 'Join the table to chat.')
    check(typeof b.text === 'string' && b.text.trim() && b.text.length <= 160,
      'Enter a message up to 160 characters.')
    const messages = recentChat(r.code, 0)
    const id = Math.max(Date.now(), (messages.at(-1)?.id ?? 0) + 1)
    const { name } = participant
    messages.push({ id, seat: me, name, text: b.text.trim().replace(/\s+/g, ' '), expires: Date.now() + 10000 })
    chats.set(r.code, messages.slice(-30))
    return { chat: recentChat(r.code, b.after ?? 0) }
  }

  // Only the host issues recovery links. Store the hash, then consume it when
  // the new browser confirms the transfer. The seat keeps its hand and pawns.
  if (op === 'recovery') {
    check(
      uid === r.host && r.g?.winner == null,
      'Only the host can help a guest rejoin an unfinished game.'
    )
    check(r.g || b.rev === r.rev, 'The lobby changed. Check the seat and try again.')
    check(Number.isInteger(b.seat) && guestSeat(r.players[b.seat], r.host), 'Choose a guest seat.')
    const key = secret()
    r.players[b.seat].recovery = { hash: digest(key), expires: Date.now() + 15 * 60000 }
    // Issuing a link does not change play or invalidate a pending move.
    query('UPDATE rooms SET state=? WHERE code=?').run(JSON.stringify(r), r.code)
    securityEvent(req, res, 'recovery_issued')
    return { key }
  }
  if (op === 'recover') {
    check(uid !== r.host, 'Hosts cannot claim guest seats.')
    check(me < 0, 'You already have a seat in this game.')
    const hash = digest(b.key)
    const player = r.players[b.seat]
    check(
      Number.isInteger(b.seat) &&
        guestSeat(player, r.host) &&
        player.recovery?.hash === hash &&
        player.recovery.expires > Date.now() &&
        r.g?.winner == null,
      'Link expired or already used. Ask the host for a new link.'
    )
    if (visitor) login(uid)
    calls.get(r.code)?.delete(player.uid)
    r.viewers = r.viewers.filter(

      // Remove the matching identity from the audience.
      (p) => p.uid !== uid
    )
    player.uid = uid
    delete player.recovery
    securityEvent(req, res, 'recovery_success')
  } else if (op === 'join') {
    if (b.asAccount || b.asGuest) check(user, 'Sign in again or reopen the invitation.')
    if (participant && !b.asGuest) return view(r, uid)
    const name = b.asAccount ? user.name : clean(b.name)
    const taken = [...r.players, ...r.viewers].some(

      // Check both players and viewers for a conflicting display name.
      (p) => p?.name === name
    )
    // Let a signed-in newcomer choose another display name if needed.
    if (taken && b.asAccount) return view(r, uid)
    check(!taken, 'That name is taken.')
    if (visitor) login(uid)
    let guestKey
    if (b.asGuest) {
      guestKey = secret()
      uid = secret()
      query('INSERT INTO sessions VALUES(?,?,?)').run(
        guestToken(r.code, guestKey), uid, Date.now() + 90 * 86400000
      )
    }
    r.viewers.push({ uid, name })
    if (r.g) {
      // A late viewer must not invalidate a player's pending move.
      query('UPDATE rooms SET state=? WHERE code=?').run(JSON.stringify(r), r.code)
    } else save(r)
    return { ...view(r, uid), guestKey }
  } else if (op === 'configure' || op === 'start') {
    check(uid === r.host && !r.g, 'Only the host can change an unlocked game.')
    check(b.rev === r.rev, 'The lobby changed. Review the latest seats and try again.')
    if (op === 'configure') configure(r, b)
    else {
      check(r.players.every(Boolean), 'Fill every seat before locking the game.')
      for (const player of r.players) {
        check(player.bot || player.avatar != null, 'Every player must choose an avatar first.')
      }
      r.g = start(r.n)
    }
  } else if (op === 'play') {
    // Moves need the current revision. Players can submit exchanges concurrently
    // as long as they are still exchanging for the same round.
    check(
      me >= 0 && r.g && (b.rev === r.rev || (r.g.exchange && b.round === r.g.round)),
      'Table changed. Try again.'
    )
    try {
      const exchanging = r.g.exchange
      act(r.g, me, b)
      if (!exchanging) r.lastMove = Date.now()
    } catch {
      check(false, 'Invalid move. Please try again.')
    }
  } else check(false, 'Unknown action.')
  queue(r)
  save(r)
  return view(r, uid)
}

// Serve the allowlisted static files and accept JSON requests at /api.
const server = createServer({ requestTimeout: 30000, headersTimeout: 15000 },

  // Serve allowed assets or dispatch a JSON request, converting failures into HTTP
  // responses.
  async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"
    )
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('Cache-Control', 'no-store')
    try {
      guard(req)
      const path = req.url.split('?')[0]
      if (req.method === 'GET' && ['/admin', '/admin/', '/admin.js'].includes(path)) {
        requireAdmin(sessionFor(req).uid)
        const script = path === '/admin.js'
        res.setHeader('Content-Type', script ? 'text/javascript' : 'text/html')
        return res.end(script ? adminScript : adminPage)
      }
      const file = files[path === '/' ? '/index.html' : path]
      if (req.method === 'GET' && file) {
        res.setHeader('Content-Type', file[0])
        return res.end(file[1])
      }
      if (
        path !== '/api' ||
        req.method !== 'POST' ||
        req.headers['content-type'] !== 'application/json'
      ) {
        res.writeHead(404)
        return res.end()
      }
      res.setHeader('Content-Type', 'application/json')
      // Browser clients post from the game origin. Older clients may omit
      // Fetch Metadata, so keep the JSON content type requirement as well.
      const site = req.headers['sec-fetch-site']
      check(!site || site === 'same-origin' || site === 'none', 'Invalid request origin.')
      const body = []
      let bytes = 0
      for await (const chunk of req) {
        bytes += chunk.length
        if (bytes > 8192)
          throw Object.assign(Error('Request too large.'), { client: true, status: 413 })
        body.push(chunk)
      }
      const data = JSON.parse(Buffer.concat(body).toString('utf8'))
      check(data && typeof data.op === 'string', 'Invalid request.')
      const result = await api(data, req, res)
      res.end(JSON.stringify(result))
    } catch (e) {
      recordFailure(req, res, e)
      if (!e.client && !(e instanceof SyntaxError)) console.error('Request failed', e.code || e.name)
      res.writeHead(e.status || 400)
      res.end(JSON.stringify({ error: e.client ? e.message : 'Could not process request.' }))
    }
  }
)

server.listen(Number(process.env.PORT || 3000), process.env.HOST || '0.0.0.0',

  // Let a parent process running an isolated server discover its assigned port.
  () => process.send?.({ port: server.address().port })
)

// Let in-flight requests finish and close SQLite cleanly on container updates.
process.once('SIGTERM',

  // Stop accepting connections when the container asks the server to exit.
  () => {
    server.close(

      // Close the database after the HTTP server finishes outstanding work.
      () => {
        db.close()
        process.exit(0)
      }
    )
  }
)
