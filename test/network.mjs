// Run from the project root with the same DATA_DIR as a disposable local server.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
const server = process.argv[2]
if (server) {
  assert.ok(process.env.DATA_DIR, 'Set DATA_DIR to the disposable server data directory.')
  const admin = (...args) =>
    execFileSync(process.execPath, ['server.js', ...args], { encoding: 'utf8' }).trim()
  const user = { name: 'Host', email: randomUUID() + '@example.com', password: randomUUID() }

  // Each client keeps its own cookie, like a separate browser profile.
  const clients = Array.from({ length: 5 }, () => {
    let cookie = ''
    return async function request(op, data = {}, status = 200, retry = true) {
      const response = await fetch(server + '/api', {
        method: 'POST',
        headers: { cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ op, ...data }),
      })
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie
      const result = await response.json()
      // All test clients share one IP and can exhaust the join burst.
      if (op === 'join' && response.status === 429 && retry) {
        await new Promise(resolve => setTimeout(resolve, Number(response.headers.get('Retry-After')) * 1000))
        return request(op, data, status, false)
      }
      assert.equal(response.status, status, op + ' ' + result.error)
      return result
    }
  })

  // An invitation only works for its intended address, once, before expiration.
  const [host, ...guests] = clients
  await host('register', user, 400)
  const expired = admin('invite', user.email)
  const db = new DatabaseSync(process.env.DATA_DIR + '/bonsai.db')
  db.prepare('UPDATE registration_invites SET expires=0 WHERE email=?').run(user.email)
  db.close()
  await host('register', { ...user, invite: expired }, 400)
  const revoked = admin('invite', user.email)
  admin('revoke', user.email)
  await host('register', { ...user, invite: revoked }, 400)
  const previous = admin('invite', user.email)
  const invite = admin('invite', user.email.toUpperCase())
  await host('register', { ...user, invite: previous }, 400)
  await host('register', { ...user, email: 'other@example.com', invite }, 400)
  await host('register', { ...user, name: '', invite }, 400)
  await host('register', { ...user, invite })
  await guests[0]('register', { ...user, invite }, 400)

  // Schedule a game and fill the other three seats without registering guests.
  const game = { title: 'Scheduled match', n: 4, time: Date.now() + 600000, name: user.name }
  const change = async (code, data, status) => {
    const { rev } = await host('view', { code })
    return host('configure', { code, rev, ...data }, status)
  }
  const assign = (code, seat, role = 'viewer', index = 0) => change(code, { seat, role, index })
  const lock = async (code, status) => {
    const { rev } = await host('view', { code })
    return host('start', { code, rev }, status)
  }
  const { code } = await host('create', { time: game.time })
  await change(code, { title: game.title, time: game.time + 60000 })
  await change(code, { time: Date.now() - 1000 }, 400)
  await host('logout')
  assert.equal((await host('login', user)).rooms[0].code, code)
  // Neither a new visitor nor a guest with a seat may host any type of game.
  const instant = { title: 'Immediate game', n: 2, name: 'Guest' }
  await guests[3]('create', instant, 401)
  await guests[0]('create', game, 401)
  await guests[0]('create', { ...instant, practice: true }, 401)
  for (const [i, guest] of guests.slice(0, 3).entries()) {
    const viewer = await guest('join', { code, name: 'Player ' + i })
    assert.equal(viewer.me, -1)
    await assign(code, i + 1)
  }
  assert.equal((await guests[0]('home')).rooms[0].status, 'Waiting')
  assert.deepEqual((await guests[3]('home')).rooms, [])
  await guests[0]('create', { ...instant, code }, 401)
  await guests[0]('start', { code }, 401)
  await lock(code)
  assert.equal((await guests[3]('view', { code })).game, undefined)

  // Chat uses the authenticated seat name and doesn't invalidate a pending move.
  const post = { code, text: '  Nice move!  ', name: 'Impostor', seat: 3 }
  await guests[3]('chat', post, 400)
  await guests[0]('chat', { code, text: '  ' }, 400)
  await guests[0]('chat', { code, text: 'x'.repeat(161) }, 400)
  const { rev } = await host('view', { code })
  const { chat } = await guests[0]('chat', post)
  assert.equal(chat[0].name, 'Player 0')
  assert.equal(chat[0].seat, 1)
  assert.equal(chat[0].text, 'Nice move!')
  assert.deepEqual(await host('view', { code, rev, after: 0 }), { same: true, chat, activeViewers: [] })
  assert.deepEqual((await host('view', { code, after: chat[0].id })).chat, [])
  assert.equal((await guests[3]('view', { code, after: 0 })).chat, undefined)

  // Voice signaling is private to current participants and independent of play.
  const joinAudio = { code, join: true }
  await guests[3]('voice', joinAudio, 400)
  const caller = await host('voice', joinAudio)
  const listener = await guests[0]('voice', joinAudio)
  assert.equal(listener.peers[0].id, caller.id)
  const signal = { to: listener.id, sdp: 'private offer', round: 'first' }
  const response = await host('voice', { code, id: caller.id, mic: true, signal })
  if (process.env.TURN_HOST) {
    assert.equal(caller.iceServers, undefined)
    assert.ok(listener.turnExpires > Date.now() / 1000)
    assert.notEqual(response.iceServers[0].username, listener.iceServers[0].username)
    const ack = await host('voice', { code, id: caller.id, mic: true, turnExpires: response.turnExpires })
    assert.equal(ack.iceServers, undefined)
  } else {
    assert.ok(Array.isArray(caller.iceServers))
    assert.equal(response.iceServers, undefined)
  }
  const observer = await guests[1]('voice', joinAudio)
  assert.ok(observer.peers.every((p) => !p.signal))
  const incoming = await guests[0]('voice', { code, id: listener.id })
  assert.equal(incoming.peers[0].signal.sdp, signal.sdp)
  assert.equal(incoming.peers[0].mic, true)
  await guests[1]('voice', { code, id: observer.id, leave: true })
  assert.deepEqual(await guests[1]('voice', { code, id: observer.id }), { ended: true })
  assert.equal((await host('voice', { code, id: caller.id })).peers.length, 1)

  // Verify private hands and simultaneous exchanges before trying a move.
  const players = clients.slice(0, 4)
  const views = () => Promise.all(players.map((p) => p('view', { code })))
  const initial = await views()
  assert.equal(initial[1].activeViewers, undefined)
  assert.equal(new Set(initial.flatMap((r) => r.game.hand)).size, 20)
  assert.ok(initial.every((r) => !r.game.hands && !r.game.deck && !r.game.passes))
  await Promise.all(
    players.map((p, i) =>
      p('play', { code, round: 1, rev: initial[i].rev, cards: initial[i].game.hand.slice(0, 1) })
    )
  )
  const next = await views()
  for (const [i, r] of next.entries()) {
    assert.ok(r.game.hand.includes(initial[(i + 2) % 4].game.hand[0]))
  }
  const turn = next[0].game.turn
  const action = { code, rev: next[0].rev, card: +Object.keys(next[turn].game.options)[0], path: 0 }
  await players[(turn + 1) % 4]('play', action, 400)
  await players[turn]('play', action)
  await players[turn]('play', action, 400)
  assert.ok((await views()).every((r) => r.game.history[0].card === action.card))

  // Transfer one guest seat and verify that old links and sessions lose access.
  const original = guests[0],
    replacement = guests[3]
  assert.equal((await original('home')).rooms[0].status, 'Playing')
  const before = await original('view', { code })
  const seat = 1
  await original('recovery', { code, seat }, 400)
  await host('recovery', { code, seat: 0 }, 400)
  const old = await host('recovery', { code, seat })
  const { key } = await host('recovery', { code, seat })
  await replacement('recover', { code, seat, key: old.key }, 400)
  await replacement('recover', { code, seat: 2, key }, 400)
  await guests[1]('recover', { code, seat, key }, 400)
  assert.deepEqual(await original('view', { code }), before)
  const restored = await replacement('recover', { code, seat, key })
  await original('voice', joinAudio, 400)
  assert.deepEqual((await host('voice', { code, id: caller.id })).peers, [])
  assert.equal((await replacement('voice', joinAudio)).peers[0].signal, undefined)
  assert.equal(restored.me, seat)
  assert.deepEqual(restored.game, before.game)
  assert.equal((await original('view', { code, rev: before.rev })).game, undefined)
  await original('chat', post, 400)
  assert.equal((await original('view', { code, after: 0 })).chat, undefined)
  assert.deepEqual((await original('home')).rooms, [])
  assert.equal((await replacement('home')).rooms[0].code, code)
  await original('recover', { code, seat, key }, 400)
  await original('play', { ...action, rev: restored.rev }, 400)
  const other = await host('create')
  await change(other.code, { title: 'Second match', n: 2 })
  const account = { ...user, email: randomUUID() + '@example.org' }
  await original('register', { ...account, invite: code }, 400)
  await original('register', { ...account, invite: admin('invite', account.email) })
  await original('join', { code: other.code, name: 'Registered player' })
  await assign(other.code, 1)
  await original('logout')
  assert.equal((await original('login', account)).rooms[0].code, other.code)
  await host('recovery', { code: other.code, seat: 1 }, 400)
  const waiting = await host('view', { code: other.code })
  await original('configure', { code: other.code, rev: waiting.rev, n: 3 }, 400)
  await original('start', { code: other.code, rev: waiting.rev }, 400)
  assert.equal((await lock(other.code)).status, 'Playing')
  // The admin page and every administrative operation require an active admin session.
  const adminEmail = randomUUID() + '@example.org'
  const adminUser = { ...user, email: adminEmail, name: 'Administrator' }
  const manager = guests[1]
  assert.equal((await fetch(server + '/admin')).status, 403)
  for (const op of ['adminList', 'adminEdit', 'adminInvite', 'adminRevoke']) {
    await host(op, { email: user.email, role: 'admin', name: 'Changed' }, 403)
    await guests[2](op, {}, 403)
  }
  const adminToken = admin('invite-admin', adminEmail)
  assert.equal((await manager('register', { ...adminUser, invite: adminToken })).user.role, 'admin')
  await manager('adminEdit', { email: adminEmail, name: 'Admin', role: 'team_lead' }, 400)
  await manager('adminEdit', { email: user.email, name: 'Lead', role: 'unknown' }, 400)
  const listed = await manager('adminList')
  assert.equal(listed.stats.active + listed.stats.inactive, listed.stats.playing)
  assert.ok(listed.games.some(g => g.name === game.title && g.players > 0 && g.lastMove > 0))
  assert.ok(listed.games.every(g => !('code' in g) && !('host' in g) && !('hands' in g)))
  // Include bot games and instant rooms in totals, even when they don't
  // appear in a user's schedule. An early start takes precedence over time.
  const statsDb = new DatabaseSync(process.env.DATA_DIR + '/bonsai.db')
  const fixtures = [
    { scheduled: false },
    { scheduled: true, time: Date.now() + 600000 },
    { scheduled: true, time: Date.now() + 600000, g: { winner: null }, rev: 1,
      viewers: [{ uid: adminEmail, name: 'Observer' }] },
    { scheduled: false, g: { winner: 0 } },
  ]
  const ids = fixtures.map(() => randomUUID())
  try {
    fixtures.forEach((fixture, i) => {
      const room = { code: ids[i], host: user.email, n: 2, time: Date.now(), name: 'Stats',
        players: [{ uid: user.email }, { bot: true }], ...fixture }
      statsDb.prepare('INSERT INTO rooms VALUES(?,?,?)').run(room.code, room.host, JSON.stringify(room))
    })
    const poll = { code: ids[2], rev: 1 }
    await manager('view', poll)
    const { stats, users } = await manager('adminList', { statsOnly: true })
    assert.equal(users, undefined)
    for (const key of ['playing', 'waiting', 'upcoming', 'finished', 'inactive', 'viewersOnline']) {
      assert.equal(stats[key], listed.stats[key] + 1)
    }
    // The observer alone cannot activate a game. A poll from its seated host can.
    await host('view', poll)
    const live = await manager('adminList', { statsOnly: true })
    assert.equal(live.stats.active, stats.active + 1)
    assert.equal(live.stats.inactive, stats.inactive - 1)
    assert.equal(live.stats.playing, stats.playing)
    assert.equal(live.stats.playersOnline, stats.playersOnline)
    assert.ok(live.games.some(g => g.name === 'Stats' && g.players === 1 && g.viewers === 1))
  } finally {
    for (const id of ids) statsDb.prepare('DELETE FROM rooms WHERE code=?').run(id)
    statsDb.close()
  }
  const lead = listed.users.find((u) => u.email === user.email)
  assert.equal(lead.role, 'team_lead')
  assert.equal(lead.games.length, 1)
  assert.equal(lead.games[0].name, game.title)
  assert.ok(lead.games[0].host)
  assert.ok(!('code' in lead.games[0]) && !('hash' in lead))
  const invited = { ...user, email: randomUUID() + '@example.org', role: 'admin' }
  const pending = await manager('adminInvite', invited)
  await manager('adminRevoke', invited)
  await guests[2]('register', { ...invited, invite: pending.invite }, 400)
  const fresh = await manager('adminInvite', invited)
  assert.equal(
    (await guests[2]('register', { ...invited, invite: fresh.invite })).user.role,
    'team_lead'
  )
  await manager('adminEdit', { email: user.email, name: 'New name', role: 'admin' })
  assert.equal((await host('home')).user.name, 'New name')
  await host('adminList')
  await manager('adminEdit', { email: user.email, name: user.name, role: 'team_lead' })
  await host('adminList', {}, 403)
  await manager('adminEdit', { email: adminEmail, name: 'Admin', role: 'team_lead' }, 400)
  const practice = await manager('create')
  assert.equal(practice.status, 'Waiting')
  assert.equal(practice.host, true)
  assert.deepEqual(practice.players, [adminUser.name, null, null, null])

  // Hosts can rearrange a full lobby. Stale revisions cannot change or lock it.
  const mixed = await host('create')
  await change(mixed.code, { n: 5 }, 400)
  await change(mixed.code, { seat: 4, role: 'bot' }, 400)
  await change(mixed.code, { seat: 1, role: 'viewer', index: 0 }, 400)
  await assign(mixed.code, 2, 'player')
  await assign(mixed.code, 1, 'bot')
  await assign(mixed.code, 3, 'bot')
  await lock(mixed.code, 400)
  const joined = await guests[3]('join', { code: mixed.code, name: 'Alex' })
  assert.equal(joined.me, -1)
  const seated = await assign(mixed.code, 0)
  const recovery = await host('recovery', { code: mixed.code, seat: 0, rev: seated.rev })
  const audio = await guests[3]('voice', { code: mixed.code, join: true })
  await host('start', { code: mixed.code, rev: joined.rev }, 400)
  await host('configure', { code: mixed.code, rev: joined.rev, n: 2 }, 400)
  const swapped = await assign(mixed.code, 0, 'player', 2)
  assert.equal(swapped.me, 0)
  assert.equal(swapped.players[2], 'Alex')
  await assign(mixed.code, 2, 'player', 0)
  await guests[2]('recover', { code: mixed.code, seat: 0, key: recovery.key }, 400)
  // Seat changes keep the same person's microphone connected.
  assert.equal((await guests[3]('voice', { code: mixed.code, id: audio.id })).id, audio.id)
  const started = await lock(mixed.code)
  await change(mixed.code, { title: 'Locked' }, 400)
  assert.deepEqual(started.game.passed, [false, true, false, true])
  assert.equal(started.game.hand.length, 5)

  // An unseated host can resume, recover guests (including seat zero), and watch.
  const match = { code: (await host('create')).code }
  await assign(match.code, 0, 'open')
  await assign(match.code, 1, 'bot')
  const watch = await assign(match.code, 3, 'bot')
  assert.equal(watch.me, -1)
  assert.deepEqual((await host('view', { ...match, after: 0 })).chat, [])
  const welcome = await host('chat', { ...match, text: 'Welcome', seat: 0 })
  assert.equal(welcome.chat[0].name, user.name)
  assert.equal(welcome.chat[0].seat, -1)
  assert.equal(watch.count, 2)
  assert.ok((await host('home')).rooms.some((r) => r.code === watch.code))
  assert.equal((await host('join', match)).me, -1)
  await guests[3]('join', { ...match, name: 'Pat' })
  await guests[0]('join', { ...match, name: 'Sam' })
  await assign(match.code, 0, 'viewer', 1)
  await assign(match.code, 2, 'viewer', 1)
  const roster = await host('view', match)
  await host('recovery', { ...match, rev: roster.rev, seat: 1 }, 400)
  const transfer = { ...match, seat: 0, ...await host('recovery', { ...match, rev: roster.rev, seat: 0 }) }
  await host('recover', transfer, 400)
  assert.equal((await guests[2]('recover', transfer)).me, 0)
  const spectator = await lock(match.code)
  assert.equal(spectator.host, true)
  assert.deepEqual(spectator.activeViewers, [user.name + ' (you)'])
  assert.deepEqual(spectator.game.hand, [])
  assert.deepEqual(spectator.game.options, {})
  assert.ok(!spectator.game.hands && !spectator.game.deck && !spectator.game.passes)
  await host('play', { ...match, rev: spectator.rev, cards: [0] }, 400)
  for (const player of [guests[2], guests[0]]) {
    const { game } = await player('view', match)
    await player('play', { ...match, round: game.round, cards: game.hand.slice(0, 1) })
  }
  assert.equal((await host('view', match)).game.exchange, 0)
  // Viewers survive resizing, can return, and never get private game state.
  const lobby = await host('create', { time: game.time })
  const ref = { code: lobby.code }
  for (const [i, guest] of guests.entries()) await guest('join', { ...ref, name: 'Watcher ' + i })
  const first = await guests[0]('voice', { ...ref, join: true })
  const second = await guests[1]('voice', { ...ref, join: true })
  assert.notEqual(first.id, second.id)
  assert.equal(second.peers[0].name, 'Watcher 0')
  const offer = { to: second.id, sdp: 'viewer offer', round: 'viewer' }
  await guests[0]('voice', { ...ref, id: first.id, signal: offer, mic: true })
  const received = await guests[1]('voice', { ...ref, id: second.id })
  assert.equal(received.peers[0].signal.sdp, offer.sdp)
  assert.equal(received.peers[0].mic, true)
  assert.ok(!JSON.stringify(received).includes('uid'))
  const greeting = await guests[0]('chat', { ...ref, text: 'Hello', name: 'Fake', seat: 0 })
  assert.equal(greeting.chat[0].name, 'Watcher 0')
  assert.equal(greeting.chat[0].seat, -1)
  assert.deepEqual((await guests[1]('view', { ...ref, after: 0 })).chat, greeting.chat)
  await assign(ref.code, 3)
  const smaller = await change(ref.code, { n: 3, name: 'Watching host' })
  assert.equal(smaller.viewers.length, 4)
  assert.equal(smaller.players.length, 3)
  await change(ref.code, { n: 2 })
  await assign(ref.code, 0, 'bot')
  const full = await assign(ref.code, 1, 'bot')
  assert.equal(full.viewers.length, 5)
  assert.equal(full.status, 'Waiting')
  const beforeBots = await manager('adminList', { statsOnly: true })
  const demo = await lock(ref.code)
  const afterBots = await manager('adminList', { statsOnly: true })
  assert.equal(afterBots.stats.playing, beforeBots.stats.playing + 1)
  assert.equal(afterBots.stats.active, beforeBots.stats.active + 1)
  assert.equal(afterBots.stats.inactive, beforeBots.stats.inactive)
  assert.equal(afterBots.stats.playersOnline, beforeBots.stats.playersOnline)
  assert.ok(afterBots.games.some(g => g.time === demo.time && g.active && g.botTurn && g.players === 0))
  const watched = await guests[0]('view', ref)
  assert.equal(watched.me, -1)
  assert.ok(watched.activeViewers.includes('Watcher 0 (you)'))
  assert.ok(watched.activeViewers.includes('Watching host'))
  assert.equal(watched.host, false)
  assert.ok(watched.joined)
  assert.equal((await guests[0]('voice', { ...ref, id: first.id })).id, first.id)
  const reply = await host('chat', { ...ref, text: 'Welcome' })
  assert.deepEqual((await guests[1]('view', { ...ref, after: 0 })).chat, reply.chat)
  assert.deepEqual(watched.game.hand, [])
  assert.deepEqual(watched.game.options, {})
  assert.ok(!watched.game.hands && !watched.game.deck && !watched.game.passes)
  await guests[0]('play', { ...ref, rev: watched.rev, card: 0, path: 0 }, 400)
  assert.ok((await guests[0]('home')).rooms.some((r) => r.code === ref.code))
  await guests[3]('logout')
  const late = await guests[3]('join', { ...ref, name: 'Late viewer' })
  assert.deepEqual(late.game.hand, [])
  assert.equal(late.rev, demo.rev)
  assert.ok(late.joined)
  const presence = await host('view', { ...ref, rev: demo.rev })
  assert.ok(presence.same)
  assert.deepEqual(presence.activeViewers, [...demo.activeViewers, 'Late viewer'])
  assert.ok(late.activeViewers.includes('Late viewer (you)'))
  const refreshed = await guests[0]('view', { ...ref, rev: watched.rev })
  assert.ok(refreshed.same)
  assert.deepEqual(refreshed.activeViewers, [...watched.activeViewers, 'Late viewer'])
  const lateCall = await guests[3]('voice', { ...ref, join: true })
  assert.deepEqual(lateCall.peers.map(p => p.name), ['Watcher 0', 'Watcher 1'])
  assert.ok(lateCall.peers.every(p => !p.signal))
  await guests[3]('chat', { ...ref, text: 'Just joined' })
  assert.equal((await host('view', { ...ref, after: 0 })).chat.at(-1).name, 'Late viewer')
  assert.equal(demo.me, -1)
  assert.equal(demo.game.exchange, 0)
  assert.ok(!('played' in demo.game))
  // An invitation can be opened by someone borrowing a signed-in host's tab.
  const shared = await host('create')
  const gameCode = { code: shared.code }
  assert.deepEqual(await host('invitation', gameCode), { ...gameCode, name: shared.name })
  const guest = await host('join', { ...gameCode, asGuest: true, name: 'Taylor' })
  const tab = { ...gameCode, guestKey: guest.guestKey }
  assert.ok(tab.guestKey)
  assert.equal(guest.host, false)
  assert.equal(guest.me, -1)
  assert.equal((await host('view', tab)).viewer, 0)
  assert.equal((await host('view', gameCode)).host, true)
  await host('view', { ...tab, code }, 400)
  await host('view', { ...tab, guestKey: '0'.repeat(64) }, 400)
  await host('configure', { ...tab, n: 2, rev: guest.rev }, 400)
  await host('start', { ...tab, rev: guest.rev }, 400)
  await host('adminList', tab, 400)
  const greetingFromGuest = await host('chat', { ...tab, text: 'Hi' })
  assert.equal(greetingFromGuest.chat[0].name, 'Taylor')
  const guestVoice = await host('voice', { ...tab, join: true })
  const hostVoice = await host('voice', { ...gameCode, join: true })
  assert.equal(hostVoice.peers[0].id, guestVoice.id)
  await change(shared.code, { n: 2 })
  await assign(shared.code, 1)
  const hostGame = await lock(shared.code)
  const seatedGuest = await host('view', tab)
  assert.equal(seatedGuest.me, 1)
  assert.equal(seatedGuest.host, false)
  assert.equal(seatedGuest.game.hand.length, 6)
  assert.ok(seatedGuest.game.hand.every(card => !hostGame.game.hand.includes(card)))
  await host('play', { ...tab, rev: seatedGuest.rev, cards: seatedGuest.game.hand.slice(0, 2) })
  assert.deepEqual((await host('view', gameCode)).game.passed, [false, true])
  const extra = await host('join', { ...gameCode, asGuest: true, name: 'Riley' })
  assert.deepEqual(extra.game.hand, [])
  assert.notEqual(extra.guestKey, guest.guestKey)
  assert.equal((await host('home')).user.name, user.name)
  console.log('Network checks passed for', code)
}
