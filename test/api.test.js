// =================================================================================
// Exercise Bonsai's HTTP access checks with independent browser sessions.
// Each run uses an isolated server, a temporary database and generated test data.
// =================================================================================

import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'

// =================================================================================
// Start a local test table and issue a single-use invitation through the CLI.
//
// @param t - Test context that owns the child process and temporary files.
// =================================================================================
async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), 'bonsai-api-'))
  const env = { DATA_DIR: dir, HOST: '127.0.0.1', PORT: '0', SECURE_COOKIE: '1' }
  const email = 'host@example.test'
  let child
  t.after(

    // Stop the server before deleting its SQLite files.
    async () => {
      if (child && child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit')
        child.kill()
        await exited
      }
      rmSync(dir, { recursive: true, force: true })
    }
  )
  const invite = execFileSync(process.execPath, ['server.js', 'invite', email], { env, encoding: 'utf8' }).trim()
  child = fork('server.js', [], { env, silent: true, execArgv: [] })
  const [{ port }] = await once(child, 'message', { signal: AbortSignal.timeout(10000) })

  // Keep the cookie private to this simulated browser across requests.
  function browser() {
    let cookie = ''

    // Check the HTTP status and retain any session issued by the server.
    return async (op, fields = {}, status = 200, headers = {}) => {
      const response = await fetch('http://127.0.0.1:' + port + '/api', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', cookie, ...headers },
        body: JSON.stringify({ op, ...fields }),
      })
      const session = response.headers.get('set-cookie')
      if (status !== 200) assert.equal(session, null)
      if (session) {
        assert.ok(session.includes('HttpOnly; SameSite=Lax; Max-Age=7776000; Secure'))
        cookie = session.split(';')[0]
      }
      const data = await response.json()
      assert.equal(response.status, status, op)
      if (status !== 200) assert.deepEqual(Object.keys(data), ['error'])
      return data
    }
  }

  const host = browser()
  const password = randomBytes(24).toString('hex')
  await host('register', { invite, email, password, name: 'Host' })
  await browser()('login', { email: [email], password }, 400)
  await browser()('register', { invite, email, password, name: 'Duplicate' }, 400)
  const { code, rev } = await host('create', { code: null })
  await host('configure', { code, rev, n: 2 })
  return { host, code, browser }
}

test('guest previews identify the creator even when someone else has the first seat',

  // Keep account identifiers and the rest of the viewer list out of invitations.
  async (t) => {
    const { host, code, browser } = await setup(t)
    const visitor = browser()
    const preview = await visitor('view', { code })
    assert.equal(preview.creatorName, 'Host')
    const lobby = await browser()('join', { code, name: 'Player' })
    await host('configure', { code, rev: lobby.rev, name: 'Pat & Jo', seat: 0, role: 'viewer', index: 0 })
    const updated = await visitor('view', { code })
    assert.equal(updated.players[0], 'Player')
    assert.equal(updated.creatorName, 'Pat & Jo')
    assert.equal(updated.viewers, undefined)
    assert.ok(!JSON.stringify(updated).includes('host@example.test'))
    await visitor('join', { code, name: 'Guest', creatorName: 'Someone else' }, 400)
    await visitor('configure', { code, rev: updated.rev, name: 'Someone else' }, 401)
    assert.equal((await visitor('view', { code })).creatorName, 'Pat & Jo')
  }
)

test('only the host controls seats and only their owners can exchange cards',

  // Follow a real deal from the lobby to the first turn, checking each
  // participant's view and the unchanged room after rejected requests.
  async (t) => {
    const { host, code, browser } = await setup(t)
    const player = browser(), viewer = browser(), visitor = browser()
    await player('join', { code, name: 'Player' })
    const lobby = await viewer('join', { code, name: 'Watcher' })
    const preview = await visitor('view', { code })
    assert.equal(preview.viewers, undefined)
    await visitor('chat', { code, text: 'Hello' }, 400)
    await visitor('voice', { code, join: true }, 400)
    await viewer('create', {}, 401)
    await host('adminList', {}, 403)
    const assign = { code, rev: lobby.rev, seat: 1, role: 'viewer', index: 0 }
    await viewer('configure', assign, 401)
    const seated = await host('configure', assign)
    await host('start', { code, rev: lobby.rev }, 400)
    await host('start', { code, rev: seated.rev }, 400)
    for (const avatar of [-1, 20, 'robot', null, 1.5, '1', [1]]) {
      await player('avatar', { code, avatar }, 400)
    }
    await visitor('avatar', { code, avatar: 2 }, 400)
    await player('avatar', { code, avatar: 2, seat: 0 }, 400)
    const chosen = await player('avatar', { code, avatar: 19 })
    assert.deepEqual(chosen.avatars, [null, 19])
    await host('start', { code, rev: chosen.rev }, 400)
    const ready = await host('avatar', { code, avatar: 0 })
    const started = await host('start', { code, rev: ready.rev })
    assert.deepEqual(started.avatars, [0, 19])
    await player('avatar', { code, avatar: 1 }, 400)
    const other = await player('view', { code })
    const watching = await viewer('view', { code })
    assert.equal((await visitor('view', { code })).game, undefined)
    assert.deepEqual(watching.game.hand, [])
    assert.deepEqual(watching.game.options, {})
    for (const view of [started, other, watching]) {
      assert.equal(view.game.dealsLeft, 4)
      for (const field of ['deck', 'hands', 'passes', 'played']) assert.equal(Object.hasOwn(view.game, field), false)
    }

    const rev = started.rev
    const cards = started.game.hand.slice(0, 2)
    await viewer('play', { code, rev, cards }, 400)
    await player('play', { code, rev, cards, seat: 0 }, 400)
    await player('play', { code, rev, cards }, 400)
    await host('play', { code, rev, cards, discardAll: true }, 400)
    await host('play', { code, rev, cards: [cards[0], cards[0]] }, 400)
    assert.deepEqual(await host('view', { code }), started)

    await host('play', { code, rev, cards })
    const waiting = await player('view', { code })
    assert.deepEqual(waiting.game.hand, other.game.hand)
    assert.deepEqual(waiting.game.passed, [true, false])
    const dealt = await player('play', { code, rev, round: other.game.round, cards: other.game.hand.slice(0, 2) })
    assert.equal(dealt.game.exchange, 0)
    const [active, idle] = dealt.game.turn === 0 ? [host, player] : [player, host]
    const turn = await active('view', { code })
    const card = Number(Object.keys(turn.game.options)[0])
    const play = { code, rev: turn.rev, card, path: 0 }
    await idle('play', play, 400)
    await active('play', { ...play, path: -1 }, 400)
    await active('play', { ...play, card: String(card) }, 400)
    assert.deepEqual(await active('view', { code }), turn)
    await active('play', play)
    await active('play', play, 400)
  }
)

test('guest sessions stay in their room and malformed requests leave state intact',

  // A borrowed tab must never inherit the signed-in host's permissions.
  async (t) => {
    const { host, code, browser } = await setup(t)
    const guest = await host('join', { code, asGuest: true, name: 'Guest' })
    const { guestKey, rev } = guest
    const borrowed = browser()
    assert.equal((await borrowed('view', { code, guestKey })).host, false)
    const second = await host('create')
    await host('view', { code: second.code, guestKey }, 400)
    await host('configure', { code, guestKey, rev, n: 3 }, 400)
    await host('view', { code: [code] }, 400)
    await host('join', { code, asGuest: 'true', name: 'Invalid' }, 400)
    await host('configure', { code, rev, n: 3 }, 400, { 'Sec-Fetch-Site': 'cross-site' })
    await host('chat', { code, text: 'x'.repeat(8192) }, 413)
    const call = await host('voice', { code, join: true, mic: false })
    await host('voice', { code, join: true, signal: {} }, 400)
    const peer = await borrowed('voice', { code, guestKey, join: true, mic: false })
    const signal = { to: peer.id, round: '1', sdp: 'test description' }
    await host('voice', { code, id: call.id, mic: true, signal: { ...signal, sdp: [] } }, 400)
    const candidate = 'candidate:1 1 udp 1 192.0.2.1 12345 typ host'
    for (const bad of [
      { candidates: 'bad' }, { candidates: [null] }, { candidates: [candidate + '\r\na=bad'] },
      { candidates: Array(65).fill(candidate) }, { candidates: [candidate + 'x'.repeat(1024)] },
      { mode: 'http' }, { mode: ['udp'] }, { quota: 486 }, { relay: 1 }, { complete: [] }, { failed: 'true' }, { from: peer.id },
    ]) {
      await host('voice', { code, id: call.id, mic: true, signal: { ...signal, ...bad } }, 400)
    }
    const update = { ...signal, candidates: [candidate], mode: 'tcp', quota: true, relay: true, complete: true, failed: false }
    const spoof = await borrowed('voice', { code, guestKey, id: call.id, signal: update })
    assert.deepEqual(spoof, { ended: true })
    const before = await borrowed('voice', { code, guestKey, id: peer.id })
    assert.equal(before.peers[0].mic, false)
    assert.equal(before.peers[0].signal, undefined)
    await host('voice', { code, id: call.id, signal })
    const after = await borrowed('voice', { code, guestKey, id: peer.id })
    assert.equal(after.peers[0].signal.sdp, signal.sdp)
    await host('voice', { code, id: call.id, signal: update })
    const latest = await borrowed('voice', { code, guestKey, id: peer.id })
    assert.deepEqual(latest.peers[0].signal, {
      from: call.id, round: '1', sdp: signal.sdp, candidates: [candidate], mode: 'tcp', quota: true, relay: true, complete: true, failed: false,
    })
    const poll = await host('voice', { code, id: call.id, join: false, mic: false })
    assert.equal(poll.id, call.id)
    assert.equal((await host('view', { code })).rev, rev)

    const seated = await host('configure', { code, rev, seat: 1, role: 'viewer', index: 0 })
    const recovery = { code, rev: seated.rev, seat: 1 }
    await borrowed('recovery', { ...recovery, guestKey }, 400)
    const { key } = await host('recovery', recovery)
    const replacement = browser()
    await replacement('recover', { code, seat: 1, key: [key] }, 400)
    assert.equal((await replacement('recover', { code, seat: 1, key })).me, 1)
    await browser()('recover', { code, seat: 1, key }, 400)
    assert.equal((await borrowed('view', { code, guestKey })).joined, false)
  }
)

test('bots get robots and only active game viewers can control their own reactions',

  // Exercise the audience API without advancing the game revision or exposing IDs.
  async (t) => {
    const { host, code, browser } = await setup(t)
    const viewer = browser(), outsider = browser()
    await viewer('join', { code, name: 'Guest' })
    const lobby = await viewer('avatar', { code, avatar: 9 })
    assert.deepEqual(lobby.viewerAvatars, [9])
    await viewer('react', { code, kind: 'sad' }, 400)
    const seated = await host('configure', { code, rev: lobby.rev, seat: 1, role: 'bot' })
    assert.deepEqual(seated.avatars, [null, 'robot'])
    const ready = await host('avatar', { code, avatar: 6 })
    const { rev } = await host('start', { code, rev: ready.rev })
    await host('react', { code, kind: 'dance' }, 400)
    await outsider('react', { code, kind: 'sad' }, 400)
    await viewer('react', { code, kind: 'dance', name: 'Host' }, 400)
    for (const kind of [null, ['sad'], 'sing']) await viewer('react', { code, kind }, 400)
    await viewer('avatar', { code, rev, avatar: 3 }, 400)
    await viewer('avatar', { code, rev: lobby.rev, avatar: 2 }, 400)
    await viewer('avatar', { code, rev, seat: 0, avatar: 3 }, 400)
    for (const kind of ['sad', 'dance']) {
      await viewer('react', { code, kind, rev })
      const result = await host('view', { code, rev })
      assert.equal(result.same, true)
      const [person] = result.activeViewers
      assert.equal(person.name, 'Guest')
      assert.equal(person.avatar, 9)
      assert.equal(person.reaction, kind)
      assert.ok(person.remaining > 0 && person.remaining <= 5000)
      assert.equal(person.uid, undefined)
    }
    const late = browser()
    await late('join', { code, name: 'Late' })
    await late('avatar', { code, rev, avatar: 5 }, 400)
    const audience = await host('view', { code, rev })
    assert.equal(audience.same, true)
    assert.equal(audience.activeViewers.at(-1).avatar, 0)
    const preview = await outsider('view', { code })
    assert.equal(preview.activeViewers, undefined)
    assert.equal(preview.avatars, undefined)
  }
)
