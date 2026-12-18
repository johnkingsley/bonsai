import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { configureTurn } from '../turn.js'

test('TURN fails closed on partial configuration and signs renewable credentials', (t) => {
  const dir = mkdtempSync(tmpdir() + '/bonsai-turn-')
  t.after(() => rmSync(dir, { recursive: true }))
  const env = { TURN_HOST: 'turn.example.org', TURN_SECRET_FILE: dir + '/secret' }
  assert.equal(configureTurn({}), null)
  assert.throws(() => configureTurn({ TURN_HOST: env.TURN_HOST }))
  assert.throws(() => configureTurn(env))
  writeFileSync(env.TURN_SECRET_FILE, 'weak')
  assert.throws(() => configureTurn(env))
  const key = 'ab'.repeat(32)
  writeFileSync(env.TURN_SECRET_FILE, key + '\n')
  assert.throws(() => configureTurn({ ...env, TURN_HOST: 'example.org/path' }))
  for (const port of ['0', '65536', '5349', '49160', '49259', '3479/udp']) {
    assert.throws(() => configureTurn({ ...env, TURN_PORT: port }), /TURN_PORT/)
  }
  const custom = configureTurn({ ...env, TURN_PORT: '3479' })
  assert.deepEqual(custom('guest', {}).iceServers[0].urls, [
    'turn:turn.example.org:3479?transport=udp',
    'turn:turn.example.org:3479?transport=tcp',
    'turns:turn.example.org:5349?transport=tcp',
  ])
  const issue = configureTurn(env)
  const session = {}
  const uid = 'alice@example.org'
  const first = issue(uid, session, undefined, 1000000)
  const [server] = first.iceServers
  assert.equal(first.turnExpires, 1600)
  assert.match(server.username, /^1600:[0-9a-f]{32}$/)
  assert.equal(server.credential, createHmac('sha1', key).update(server.username).digest('base64'))
  assert.deepEqual(server.urls, [
    'turn:turn.example.org:3478?transport=udp',
    'turn:turn.example.org:3478?transport=tcp',
    'turns:turn.example.org:5349?transport=tcp',
  ])
  assert.deepEqual(issue(uid, session, 1600, 1479999), {})
  const renewed = issue(uid, session, 1600, 1480000)
  assert.equal(renewed.turnExpires, 2080)
  assert.deepEqual(issue(uid, session, 1600, 1481000), renewed)
  assert.notEqual(renewed.iceServers[0].credential, server.credential)
  assert.equal(renewed.iceServers[0].username.slice(5), server.username.slice(5))
  assert.notEqual(issue('guest', {}, undefined, 1000000).iceServers[0].username, server.username)
})
