// =================================================================================
// Test relay configuration, credential signing and renewal for Bonsai voice
// sessions using a temporary secret file.
// =================================================================================

import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { configureTurn } from '../turn.js'

test('TURN fails closed on partial configuration and signs renewable credentials',

  // Exercise disabled, invalid and working relay configurations, then advance the
  // clock to check renewal and retry behavior.
  (t) => {
    const dir = mkdtempSync(tmpdir() + '/bonsai-turn-')
    t.after(

      // Remove the temporary signing key and directory after the test.
      () => rmSync(dir, { recursive: true })
    )
    const env = { TURN_HOST: 'turn.example.org', TURN_SECRET_FILE: dir + '/secret' }
    assert.equal(configureTurn({}), null)
    assert.throws(

      // Supply a relay host without a secret file setting.
      () => configureTurn({ TURN_HOST: env.TURN_HOST })
    )
    assert.throws(

      // Point to a signing key that does not yet exist.
      () => configureTurn(env)
    )
    writeFileSync(env.TURN_SECRET_FILE, 'weak')
    assert.throws(

      // Try to load the invalid secret just written to disk.
      () => configureTurn(env)
    )
    const key = 'ab'.repeat(32)
    writeFileSync(env.TURN_SECRET_FILE, key + '\n')
    assert.throws(

      // Pass a URL path where only a hostname is allowed.
      () => configureTurn({ ...env, TURN_HOST: 'example.org/path' })
    )
    for (const port of ['0', '65536', '5349', '49160', '49260', '49309', '3479/udp']) {
      assert.throws(

        // Check rejection of malformed, reserved or out-of-range relay ports.
        () => configureTurn({ ...env, TURN_PORT: port }), /TURN_PORT/)
    }
    for (const port of ['49159', '49310']) {
      assert.equal(typeof configureTurn({ ...env, TURN_PORT: port }), 'function')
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
  }
)

test('Coturn and Docker reserve the same 150 UDP ports for 128 allocations',

  // Check the deployed quotas and ensure Docker publishes the entire relay range.
  () => {
    const config = readFileSync(new URL('../deployment/turnserver.conf', import.meta.url), 'utf8')
    const compose = readFileSync(new URL('../deployment/compose.turn.yaml', import.meta.url), 'utf8')
    assert.match(config, /^user-quota=32$/m)
    assert.match(config, /^total-quota=128$/m)
    assert.match(config, /^max-bps=32000$/m)
    const capacity = Number(config.match(/^bps-capacity=(\d+)$/m)?.[1])
    assert.equal(capacity, 128 * 32000)
    assert.match(config, /^min-port=49160$/m)
    assert.match(config, /^max-port=49309$/m)
    assert.ok(compose.includes('${TURN_IP}:49160-49309:49160-49309/udp'))
  }
)
