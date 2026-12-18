// HTTP server and SQLite storage. The browser sends an operation (op) to /api.
// Each room contains the seats, host, revision and optional game state (r.g).
// Game rules live in game.js. Only view() prepares private game data for a player.
import { createServer } from 'node:http'
import { readFileSync, mkdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { guard, throttle, securityEvent, recordFailure } from './security.js'
import { configureTurn } from './turn.js'
import { start, act, choices, bot, canDiscardAll } from './game.js'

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

const query = (sql) => db.prepare(sql)
// Existing accounts and outstanding invitations receive the least privileged role.
for (const table of ['users', 'registration_invites']) {
  if (
    !query(`PRAGMA table_info(${table})`)
      .all()
      .some((column) => column.name === 'role')
  ) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN role TEXT NOT NULL DEFAULT 'team_lead'
      CHECK(role IN ('team_lead', 'admin'))`)
  }
}
const secret = () => randomBytes(32).toString('hex')
const digest = (value) => createHash('sha256').update(value).digest('hex')

// Accounts use email addresses as IDs. Guests have random IDs.
const guestSeat = (player, host) => player?.uid !== host && !!player?.uid && !player.uid.includes('@')
const key = (pass, salt) => promisify(scrypt)(pass, salt, 64)

function accountEmail(value) {
  const email = String(value).trim().toLowerCase()
  check(
    email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),
    'Enter a valid email address.'
  )
  return email
}

// Admins can invite team leads. Only the server console can issue an admin invitation.
// Only the digest is stored. Reissuing for the same address replaces the old code.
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
  'sounds.js': 'text/javascript',
  'counts.wav': 'audio/wav',
  'moves.wav': 'audio/wav',
  'diagnostics.js': 'text/javascript',
  'voice.js': 'text/javascript',
  'app.js': 'text/javascript',
  'uqr.js': 'text/javascript',
  'logo.svg': 'image/svg+xml',
})) {
  files['/' + name] = [type, readFileSync('public/' + name)]
}

function check(ok, msg) {
  if (!ok) throw Object.assign(Error(msg), { client: true })
}
function clean(v) {
  check(typeof v === 'string' && v.trim() && v.length <= 24, 'Enter a name up to 24 characters.')
  return v.trim()
}

// Every visible change increments the revision checked by polling clients.
function save(r) {
  r.rev++
  query('INSERT OR REPLACE INTO rooms VALUES(?,?,?)').run(r.code, r.host, JSON.stringify(r))
}

function getRoom(code) {
  const row = query('SELECT state FROM rooms WHERE code=?').get(String(code))
  check(row, 'Game not found. Check your invite code.')
  const room = JSON.parse(row.state)
  // Older waiting rooms only stored occupied seats.
  while (room.players.length < room.n) room.players.push(null)
  room.viewers ??= []
  // Older spectator hosts had no entry of their own.
  if (!room.g && ![...room.players, ...room.viewers].some((p) => p?.uid === room.host)) {
    const name = query('SELECT name FROM users WHERE email=?').get(room.host)?.name || 'Host'
    room.viewers.push({ uid: room.host, name })
  }
  return room
}

function meetingTime(time) {
  check(Number.isSafeInteger(time) && time > Date.now() && time < 8.64e15,
    'Choose a future date and time.')
  return time
}

// Seat and viewer indices are valid only for the revision the host edited.
function configure(r, b) {
  if (b.title !== undefined) r.name = clean(b.title)
  if (b.time !== undefined) {
    check(r.scheduled, 'Only scheduled games have a meeting time.')
    r.time = meetingTime(b.time)
  }
  if (b.name !== undefined) {
    const host = [...r.players, ...r.viewers].find((p) => p?.uid === r.host)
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
  const people = [...r.players, ...r.viewers].filter((p) => p?.uid)
  const names = new Set(people.map((p) => p.name))
  check(names.size === people.length, 'That name is taken.')
  // A viewer with a bot's usual name must not block the host from adding it.
  r.players.forEach((p, i) => {
    if (!p?.bot) return
    const name = ['Aki', 'Sora', 'Ren', 'Hana'][i]
    p.name = name + ' (bot)'
    for (let n = 2; names.has(p.name); n++) p.name = name + ' ' + n + ' (bot)'
  })
  // Recovery links belong to the original seat. Audio follows the person.
  before.forEach((p, i) => {
    if (p && p !== r.players[i]) delete p.recovery
  })
}

function member(r, uid) {
  if (!uid) return
  return r.players.find((p) => p?.uid === uid) ?? r.viewers.find((p) => p.uid === uid) ??
    (uid === r.host ? { name: 'Host' } : undefined)
}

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
const playerWindow = 15000
const viewerWindow = 10000
setInterval(() => {
  const now = Date.now()
  for (const [code, people] of presence) {
    for (const [uid, seen] of people) {
      if (seen <= now - playerWindow) people.delete(uid)
    }
    if (!people.size) presence.delete(code)
  }
}, 10000).unref()

// Send only the requesting player’s hand and legal moves. The deck, other hands
// and private exchange selections stay on the server.
function view(r, uid, rev) {
  const me = r.players.findIndex((x) => x?.uid === uid)
  const viewer = r.viewers.findIndex((p) => p.uid === uid)
  const now = Date.now()
  if (viewer >= 0 || (me >= 0 && r.g && r.g.winner == null)) {
    if (!presence.has(r.code)) presence.set(r.code, new Map())
    presence.get(r.code).set(uid, now)
  }
  const result = {}
  if (r.g && r.g.winner == null && (uid === r.host || viewer >= 0)) {
    const seen = presence.get(r.code)
    result.activeViewers = r.viewers.filter((p) => seen?.get(p.uid) > now - viewerWindow)
      .map((p) => p.name + (p.uid === uid ? ' (you)' : ''))
  }
  if (rev === r.rev) return { same: true, ...result }
  const room = {
    ...summary(r),
    ...result,
    me,
    rev: r.rev,
    host: uid === r.host,
    players: r.players.map((x) => x?.name ?? null),
  }
  room.joined = me >= 0 || viewer >= 0 || room.host
  if (!r.g) {
    room.scheduled = r.scheduled
    room.bots = r.players.map((p) => !!p?.bot)
    room.viewer = viewer
    room.viewers = r.viewers.map((p) => p.name)
  }
  if (room.host && r.g?.winner == null) room.recoverable = r.players.map((p) => guestSeat(p, r.host))
  if (r.g && room.joined) {
    const { hands, deck, passes, played, ...state } = r.g
    const options = me >= 0 ? choices(r.g, me) : {}
    const hand = hands[me] ?? []
    room.game = {
      ...state,
      counts: hands.map((h) => h.length),
      passed: passes.map(Boolean),
      hand,
      options,
      canDiscardAll: canDiscardAll(options, hand),
    }
  }
  return room
}

// Resolve computer exchanges immediately. Return true if a bot should play next.
function bots(r) {
  const g = r.g
  if (!g || g.winner != null) return false
  if (g.exchange) {
    r.players.forEach((p, i) => {
      if (p.bot && !g.passes[i]) bot(g, i)
    })
  }
  return !g.exchange && r.players[g.turn].bot
}

// Schedule one move at a time per room so people can follow computer turns.
const pending = new Set()

function queue(r) {
  if (pending.has(r.code) || !bots(r)) return
  pending.add(r.code)
  const motion = r.g.history[0]?.motion ?? []
  const playback = motion.reduce((total, hop) => total + hop.duration, 0)
  setTimeout(() => {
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

setInterval(() => {
  query('DELETE FROM sessions WHERE expires<?').run(Date.now())
  query('DELETE FROM registration_invites WHERE expires<=?').run(Date.now())
}, 60000).unref()

const guestToken = (code, key) => 'guest:' + digest(code + ':' + key)

function sessionFor(req) {
  const token = req.headers.cookie?.match(/(?:^|; *)bonsai=([a-f0-9]{64})(?:;|$)/)?.[1]
  const session =
    token && query('SELECT uid FROM sessions WHERE token=? AND expires>?').get(token, Date.now())
  return { token, uid: session?.uid }
}

// Look up the current role on every protected request, including existing sessions.
function requireAdmin(uid) {
  if (!uid || !query("SELECT 1 FROM users WHERE email=? AND role='admin'").get(uid)) {
    throw Object.assign(Error('Administrator access required.'), { client: true, status: 403 })
  }
}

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
  const accounts = new Map(users.map((user) => [user.email, { ...user, games: [] }]))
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
      const players = room.players.filter(p => p && !p.bot && seen?.get(p.uid) > now - playerWindow)
      const viewers = (room.viewers ?? []).filter(p => seen?.get(p.uid) > now - viewerWindow)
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

    if (b.statsOnly || room.scheduled === false || (room.scheduled == null && room.players.some((p) => p?.bot))) continue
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
setInterval(() => {
  for (const [code, messages] of chats) {
    if (messages.at(-1).expires <= Date.now()) chats.delete(code)
  }
}, 10000).unref()

function recentChat(code, after) {
  return (chats.get(code) || []).filter((m) => m.id > after && m.expires > Date.now())
}

// Voice is ephemeral. Keep one connection per participant, separate from game revisions.
// Each browser sees only descriptions addressed to its current connection.
const calls = new Map()
const turn = configureTurn(process.env)
const iceServers = JSON.parse(process.env.ICE_SERVERS || '[{"urls":"stun:stun.l.google.com:19302"}]')

function expireCalls() {
  for (const [code, call] of calls) {
    for (const [uid, peer] of call) {
      if (peer.expires <= Date.now()) call.delete(uid)
    }
    if (!call.size) calls.delete(code)
  }
}
setInterval(expireCalls, 5000).unref()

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
    const { to, sdp, round } = b.signal
    check(typeof sdp === 'string' && typeof round === 'string' && round.length <= 64,
      'Invalid audio description.')
    for (const peer of call.values()) {
      if (peer.id === to && peer !== self) peer.signals.set(uid, { from: self.id, sdp, round })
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

// Resolve the session cookie before handling accounts, rooms or game actions.
async function api(b, req, res) {
  let { token, uid } = sessionFor(req)
  // A borrowed tab uses a separate room-scoped session. Never fall back to
  // the account cookie if that session expires or the code is wrong.
  if (b.guestKey !== undefined) {
    check(['view', 'chat', 'voice', 'play'].includes(b.op), 'Guest action unavailable.')
    check(typeof b.guestKey === 'string' && /^[a-f0-9]{64}$/.test(b.guestKey), 'Invalid guest session.')
    uid = query('SELECT uid FROM sessions WHERE token=? AND expires>?')
      .get(guestToken(b.code, b.guestKey), Date.now())?.uid
    check(uid, 'Guest session expired. Open the invitation again.')
  }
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
  const op = b.op
  req.operation = op
  throttle(req.clientIP, op, !uid)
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
  // Don't store a new session for an unrecognized API action.
  check(
    [
      'home',
      'login',
      'register',
      'create',
      'configure',
      'view',
      'join',
      'invitation',
      'start',
      'play',
      'chat',
      'recovery',
      'recover',
    ].includes(op),
    'Unknown action.'
  )
  const user = uid && query('SELECT name,role FROM users WHERE email=?').get(uid)

  if (['create', 'configure', 'start'].includes(op) && !user) {
    throw Object.assign(Error('Sign in to host a game.'), { client: true, status: 401 })
  }
  if (!uid) login(secret())

  // Hosts can resume even when they are watching.
  if (['home', 'register', 'login'].includes(op)) {
    const rooms = query(`SELECT state FROM rooms WHERE host=? OR EXISTS (
    SELECT 1 FROM json_each(rooms.state,'$.players') AS player
    WHERE json_extract(player.value,'$.uid')=?
  ) OR EXISTS (
    SELECT 1 FROM json_each(rooms.state,'$.viewers') AS viewer
    WHERE json_extract(viewer.value,'$.uid')=?
  ) ORDER BY rowid DESC`)
      .all(uid, uid, uid)
      .map((x) => summary(JSON.parse(x.state)))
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
  const me = r.players.findIndex((x) => x?.uid === uid)
  const participant = member(r, uid)
  if (op === 'view') {
    const result = view(r, uid, b.rev)
    if (participant && Number.isSafeInteger(b.after)) result.chat = recentChat(r.code, b.after)
    return result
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
    const hash = digest(String(b.key))
    const player = r.players[b.seat]
    check(
      Number.isInteger(b.seat) &&
        guestSeat(player, r.host) &&
        player.recovery?.hash === hash &&
        player.recovery.expires > Date.now() &&
        r.g?.winner == null,
      'Link expired or already used. Ask the host for a new link.'
    )
    calls.get(r.code)?.delete(player.uid)
    r.viewers = r.viewers.filter((p) => p.uid !== uid)
    player.uid = uid
    delete player.recovery
    securityEvent(req, res, 'recovery_success')
  } else if (op === 'join') {
    if (b.asAccount || b.asGuest) check(user, 'Sign in again or reopen the invitation.')
    if (participant && !b.asGuest) return view(r, uid)
    const name = b.asAccount ? user.name : clean(b.name)
    const taken = [...r.players, ...r.viewers].some((p) => p?.name === name)
    // Let a signed-in newcomer choose another display name if needed.
    if (taken && b.asAccount) return view(r, uid)
    check(!taken, 'That name is taken.')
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
const server = createServer({ requestTimeout: 30000, headersTimeout: 15000 }, async (req, res) => {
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
})

server.listen(Number(process.env.PORT || 3000), process.env.HOST || '0.0.0.0')

// Let in-flight requests finish and close SQLite cleanly on container updates.
process.once('SIGTERM', () => {
  server.close(() => {
    db.close()
    process.exit(0)
  })
})
