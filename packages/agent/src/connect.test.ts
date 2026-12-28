import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Keypair } from '@stellar/stellar-sdk'
import { ConnectError, completeConnection, connectWithOryne, parseConnectCallback } from './connect.ts'

const base = { clientId: 'app_1', redirectUri: 'https://example.com/cb', perTx: '2', budget: 50 }

test('builds a consent address with the limits and a fresh key', () => {
  const connection = connectWithOryne({ ...base, windowDays: 7, payees: ['GA', 'GB'], name: 'My app' })
  const url = new URL(connection.url)
  assert.equal(url.origin + url.pathname, 'https://pay.oryne.org/app/connect')
  assert.equal(url.searchParams.get('client_id'), 'app_1')
  assert.equal(url.searchParams.get('redirect_uri'), 'https://example.com/cb')
  assert.equal(url.searchParams.get('agent'), connection.publicKey)
  assert.equal(url.searchParams.get('per_tx'), '2')
  assert.equal(url.searchParams.get('budget'), '50')
  assert.equal(url.searchParams.get('window_days'), '7')
  assert.equal(url.searchParams.get('payees'), 'GA,GB')
  assert.equal(url.searchParams.get('state'), connection.state)
  assert.equal(Keypair.fromSecret(connection.secret).publicKey(), connection.publicKey)
  assert.notEqual(connectWithOryne(base).secret, connection.secret)
})

test('rejects bad limits', () => {
  assert.throws(() => connectWithOryne({ ...base, perTx: '0' }))
  assert.throws(() => connectWithOryne({ ...base, perTx: '60' }))
  assert.throws(() => connectWithOryne({ ...base, budget: 'lots' }))
  assert.throws(() => connectWithOryne({ ...base, clientId: '' }))
})

test('reads the callback and checks state', () => {
  const { publicKey, state } = connectWithOryne(base)
  const ok = `https://example.com/cb?wallet=CWALLET&agent=${publicKey}&tx=abc&state=${state}`
  assert.deepEqual(parseConnectCallback(ok, state), { wallet: 'CWALLET', agent: publicKey, tx: 'abc' })
  assert.throws(() => parseConnectCallback(ok, 'other'), /state/)
  assert.throws(() => parseConnectCallback(ok, ''), /state/)
})

test('a declined connection throws ConnectError', () => {
  assert.throws(
    () => parseConnectCallback('https://example.com/cb?error=access_denied&state=s', 's'),
    (error) => error instanceof ConnectError && error.code === 'access_denied',
  )
})

test('completeConnection returns an agent for the connected key only', () => {
  const connection = connectWithOryne(base)
  const callbackUrl = `https://example.com/cb?wallet=CWALLET&agent=${connection.publicKey}&state=${connection.state}`
  const agent = completeConnection({ callbackUrl, state: connection.state, secret: connection.secret })
  assert.equal(agent.publicKey, connection.publicKey)
  assert.equal(agent.wallet, 'CWALLET')
  assert.throws(
    () => completeConnection({ callbackUrl, state: connection.state, secret: Keypair.random().secret() }),
    /does not belong/,
  )
})
