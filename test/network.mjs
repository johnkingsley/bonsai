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
    return async (op, data = {}, status = 200) => {
      const response = await fetch(server + '/api', {
        method: 'POST',
        headers: { cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ op, ...data }),
      })
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie
      const result = await response.json()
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
  const { code } = await host('create', game)
  await host('logout')
  assert.equal((await host('login', user)).rooms[0].code, code)
  // Neither a new visitor nor a guest with a seat may host any type of game.
  const instant = { title: 'Immediate game', n: 2, name: 'Guest' }
  await guests[3]('create', instant, 401)
  await guests[0]('create', game, 401)
  await guests[0]('create', { ...instant, practice: true }, 401)
  for (const [i, guest] of guests.slice(0, 3).entries()) {
    await guest('join', { code, name: 'Player ' + i })
  }
  assert.equal((await guests[0]('home')).rooms[0].status, 'Waiting')
  assert.deepEqual((await guests[3]('home')).rooms, [])
  await guests[0]('create', { ...instant, code }, 401)
  await guests[0]('start', { code }, 401)
  await host('start', { code })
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
  assert.deepEqual(await host('view', { code, rev, after: 0 }), { same: true, chat })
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
  const other = await host('create', { title: 'Second match', n: 2, name: 'Host' })
  const account = { ...user, email: randomUUID() + '@example.org' }
  await original('register', { ...account, invite: code }, 400)
  await original('register', { ...account, invite: admin('invite', account.email) })
  await original('join', { code: other.code, name: 'Registered player' })
  await original('logout')
  assert.equal((await original('login', account)).rooms[0].code, other.code)
  await host('recovery', { code: other.code, seat: 1 }, 400)
  await original('start', { code: other.code }, 400)
  assert.equal((await host('start', { code: other.code })).status, 'Playing')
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
  const practice = await manager('create', { ...instant, name: 'Admin', practice: true })
  assert.equal(practice.status, 'Playing')
  assert.equal(practice.host, true)
  // Mixed tables keep bot and host positions when friends join.
  await host('create', { ...instant, seats: ['you', 'you'] }, 400)
  await host('create', { ...instant, seats: ['bot'] }, 400)
  const mixed = await host('create', {
    ...instant, n: 4, seats: ['friend', 'bot', 'you', 'bot'],
  })
  assert.equal(mixed.me, 2)
  assert.equal(mixed.count, 3)
  assert.equal(mixed.status, 'Waiting')
  await host('start', { code: mixed.code }, 400)
  const joined = await guests[2]('join', { code: mixed.code, name: 'Alex' })
  assert.equal(joined.me, 0)
  const started = await host('start', { code: mixed.code })
  assert.deepEqual(started.game.passed, [false, true, false, true])
  assert.equal(started.game.hand.length, 5)

  // An unseated host can resume, recover guests (including seat zero), and watch.
  const watch = await host('create', {
    title: 'Watching', n: 4, seats: ['friend', 'bot', 'friend', 'bot'],
  })
  const match = { code: watch.code }
  assert.equal(watch.me, -1)
  assert.deepEqual((await host('view', { ...match, after: 0 })).chat, [])
  const welcome = await host('chat', { ...match, text: 'Welcome', seat: 0 })
  assert.equal(welcome.chat[0].name, user.name)
  assert.equal(welcome.chat[0].seat, -1)
  assert.equal(watch.count, 2)
  assert.ok((await host('home')).rooms.some((r) => r.code === watch.code))
  await host('join', { ...match, name: 'Host' }, 400)
  await guests[3]('join', { ...match, name: 'Pat' })
  assert.equal((await guests[0]('join', { ...match, name: 'Sam' })).me, 2)
  await host('recovery', { ...match, seat: 1 }, 400)
  const transfer = { ...match, seat: 0, ...await host('recovery', { ...match, seat: 0 }) }
  await host('recover', transfer, 400)
  assert.equal((await guests[2]('recover', transfer)).me, 0)
  const spectator = await host('start', match)
  assert.equal(spectator.host, true)
  assert.deepEqual(spectator.game.hand, [])
  assert.deepEqual(spectator.game.options, {})
  assert.ok(!spectator.game.hands && !spectator.game.deck && !spectator.game.passes)
  await host('play', { ...match, rev: spectator.rev, cards: [0] }, 400)
  for (const player of [guests[2], guests[0]]) {
    const { game } = await player('view', match)
    await player('play', { ...match, round: game.round, cards: game.hand.slice(0, 1) })
  }
  assert.equal((await host('view', match)).game.exchange, 0)
  const demo = await host('create', { ...instant, seats: ['bot', 'bot'] })
  assert.equal(demo.me, -1)
  assert.equal(demo.game.exchange, 0)
  assert.ok(!('played' in demo.game))
  console.log('Network checks passed for', code)
}
