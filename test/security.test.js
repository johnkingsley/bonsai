import test from 'node:test'
import assert from 'node:assert/strict'
import { clientAddress, makeLimiter, recordFailure } from '../security.js'

function request(peer, forwarded) {
  return {
    socket: { remoteAddress: peer },
    headers: { 'x-bonsai-client-ip': forwarded, 'x-forwarded-for': '192.0.2.8' },
  }
}

test('direct mode ignores proxy headers and normalizes mapped addresses', () => {
  assert.equal(clientAddress(request('::ffff:192.0.2.4', '192.0.2.9'), ''), '192.0.2.4')
})

test('proxy mode requires a trusted peer and exactly one plain IP address', () => {
  const gateway = '172.30.87.1'
  assert.equal(clientAddress(request('192.0.2.4', '192.0.2.9'), gateway), null)
  for (const invalid of [
    undefined,
    '',
    '192.0.2.9, 127.0.0.1',
    'example.org',
    '::1%eth0',
    '127.0.0.1\n',
  ]) {
    assert.equal(clientAddress(request(gateway, invalid), gateway), null)
  }
  for (const valid of ['192.0.2.9', '2001:db8::1234']) {
    assert.equal(clientAddress(request(gateway, valid), gateway), valid)
  }
})

test('rate limits are separate by operation and IP, and recover gradually', () => {
  const limit = makeLimiter()
  for (let i = 0; i < 20; i++) limit('192.0.2.1', 'accounts', 0)
  assert.throws(() => limit('192.0.2.1', 'accounts', 1), { status: 429, retry: 3 })
  limit('192.0.2.2', 'accounts', 1)
  limit('192.0.2.1', 'rooms', 1)
  limit('192.0.2.1', 'accounts', 3000)
  assert.throws(() => limit('192.0.2.1', 'accounts', 3000), { status: 429 })
})

test('security logs contain only the event, time and IP, even for invalid input', (t) => {
  const log = t.mock.method(console, 'info', () => {})
  const res = {
    setHeader(name, value) {
      this[name] = value
    },
  }
  const req = { clientIP: '2001:db8::1', operation: 'login' }
  const error = { client: true, message: 'sensitive input' }
  recordFailure(req, res, error)
  assert.equal(res['X-Bonsai-Event'], 'login_failed')
  assert.deepEqual(log.mock.calls[0].arguments.slice(1), [
    'bonsai',
    'event=login_failed',
    'ip=2001:db8::1',
  ])
  recordFailure(req, res, { status: 429, retry: 3 })
  assert.equal(res['Retry-After'], 3)
  assert.equal(res['X-Bonsai-Event'], 'rate_limited')
  recordFailure({ ...req, operation: 'play' }, res, error)
  assert.equal(log.mock.calls.length, 2)
})
