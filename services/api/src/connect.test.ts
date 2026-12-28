import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { Keypair } from '@stellar/stellar-sdk'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { now, openDb, type Db } from './db.ts'
import type { Chain } from './stellar.ts'
import { createWebhooks } from './webhooks.ts'

/**
 * "Connect with Oryne" against the real routes and a real (temporary) database.
 * Nothing here touches Stellar: the chain is a stand-in, and the routes under
 * test (registering apps, the consent lookup, refusing unknown apps) never use it.
 */

let dir: string
let db: Db
let app: ReturnType<typeof createApp>
const owner = Keypair.random().publicKey()
const stranger = Keypair.random().publicKey()
const tokens = { owner: 'owner-session-token', stranger: 'stranger-session-token' }

const call = async (path: string, init: { method?: string; body?: unknown; token?: string } = {}) => {
  const response = await app.request(path, {
    method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
    headers: {
      ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  })
  return { status: response.status, body: (await response.json().catch(() => ({}))) as any }
}

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'oryne-api-test-'))
  process.env.ORYNE_DATA_DIR = dir
  const config = loadConfig()
  db = await openDb({ dataDir: dir })
  const chain = {
    network: config.network,
    sponsor: Keypair.random(),
    walletWasmHash: Buffer.alloc(32),
    serial: <T>(task: () => Promise<T>) => task(),
  } as unknown as Chain
  app = createApp(config, db, chain, createWebhooks(db, { allowLocal: false }))
  for (const [subject, token] of [[owner, tokens.owner], [stranger, tokens.stranger]] as const) {
    await db.prepare('insert into sessions (token, address, expires_at) values (?, ?, ?)').run(token, subject, now() + 3600)
  }
})

after(async () => {
  await db.close()
  rmSync(dir, { recursive: true, force: true })
})

const registration = {
  name: 'Trip Planner',
  description: 'Books trips',
  website: 'https://trips.example.com',
  redirectUris: ['https://trips.example.com/oryne/callback', 'myapp://oryne/callback'],
}
let appId = ''

test('apps need a signed-in owner', async () => {
  assert.equal((await call('/v1/apps')).status, 401)
  assert.equal((await call('/v1/apps', { body: registration })).status, 401)
})

test('a developer registers an app and gets an id and a verification token', async () => {
  const { status, body } = await call('/v1/apps', { body: registration, token: tokens.owner })
  assert.equal(status, 201)
  appId = body.app.id
  assert.match(appId, /^app_/)
  assert.equal(body.app.verified, false)
  assert.match(body.app.verification.token, /^oryne-verify-/)
  assert.match(body.app.verification.file, /trips\.example\.com\/\.well-known\/oryne-app\.txt$/)
})

test('unsafe registrations are refused', async () => {
  for (const patch of [
    { redirectUris: ['http://evil.example.com/cb'] },
    { redirectUris: ['javascript:alert(1)'] },
    { redirectUris: [] },
    { name: '' },
    { website: 'ftp://example.com' },
  ]) {
    const { status } = await call('/v1/apps', { body: { ...registration, ...patch }, token: tokens.owner })
    assert.equal(status, 400, JSON.stringify(patch))
  }
})

test('only the owner sees and changes their apps', async () => {
  assert.equal((await call('/v1/apps', { token: tokens.owner })).body.apps.length, 1)
  assert.equal((await call('/v1/apps', { token: tokens.stranger })).body.apps.length, 0)
  assert.equal((await call(`/v1/apps/${appId}`, { method: 'PUT', body: { name: 'Hijacked' }, token: tokens.stranger })).status, 404)
  assert.equal((await call(`/v1/apps/${appId}/verify`, { method: 'POST', body: {}, token: tokens.stranger })).status, 404)
})

test('the consent screen can look an app up, but only for a registered return address', async () => {
  const ok = await call(`/v1/connect/apps/${appId}?redirect_uri=${encodeURIComponent('https://trips.example.com/oryne/callback')}`)
  assert.equal(ok.status, 200)
  assert.equal(ok.body.app.name, 'Trip Planner')
  assert.equal(ok.body.app.redirectOnWebsite, true)
  assert.equal(ok.body.app.verified, false)
  assert.equal('redirectUris' in ok.body.app, false) // the public view doesn't list them
  assert.equal('verification' in ok.body.app, false)

  const mobile = await call(`/v1/connect/apps/${appId}?redirect_uri=${encodeURIComponent('myapp://oryne/callback')}`)
  assert.equal(mobile.body.app.redirectOnWebsite, null)

  for (const uri of ['https://evil.example.com/steal', 'https://trips.example.com/oryne/callback/extra', '']) {
    assert.equal((await call(`/v1/connect/apps/${appId}?redirect_uri=${encodeURIComponent(uri)}`)).status, 400, uri)
  }
  assert.equal((await call(`/v1/connect/apps/app_nope?redirect_uri=x`)).status, 404)
})

test('verification fails cleanly when the site does not hold the token', async () => {
  // example.com subdomains are reserved and do not resolve to our token.
  const { status, body } = await call(`/v1/apps/${appId}/verify`, { method: 'POST', body: {}, token: tokens.owner })
  assert.equal(status, 400)
  assert.match(body.error, /Couldn't verify trips\.example\.com/)
})

test('changing the website keeps the app but clears verification', async () => {
  await db.prepare('update apps set verified_host = ?, verified_at = ? where id = ?').run('trips.example.com', now(), appId)
  assert.equal((await call('/v1/apps', { token: tokens.owner })).body.apps[0].verified, true)
  const renamed = await call(`/v1/apps/${appId}`, { method: 'PUT', body: { name: 'Trips' }, token: tokens.owner })
  assert.equal(renamed.body.app.verified, true) // same host: still verified
  const moved = await call(`/v1/apps/${appId}`, { method: 'PUT', body: { website: 'https://other.example.org' }, token: tokens.owner })
  assert.equal(moved.body.app.verified, false)
})

test('adding an agent through an unknown app is refused before anything is signed', async () => {
  await db
    .prepare('insert into wallets (id, owner, name, created_at, owner_kind) values (?, ?, ?, ?, ?)')
    .run('CWALLETTEST', owner, 'Test', now(), 'account')
  const { status, body } = await call('/v1/wallets/CWALLETTEST/agents', {
    body: { publicKey: Keypair.random().publicKey(), name: 'x', perTx: '1', budget: '5', appId: 'app_nope' },
    token: tokens.owner,
  })
  assert.equal(status, 400)
  assert.match(body.error, /not registered/)
})

test('removing the registration stops new connections but keeps existing agents', async () => {
  await db
    .prepare(
      `insert into agents (public_key, wallet_id, name, kind, per_tx, budget, window_secs, created_at, app_id, app_name)
       values (?, 'CWALLETTEST', 'Trips', 'App', '10000000', '50000000', 2592000, ?, ?, 'Trips')`,
    )
    .run('GEXISTINGAGENTKEY', now(), appId)
  assert.equal((await call(`/v1/apps/${appId}`, { method: 'DELETE', token: tokens.owner })).status, 200)
  assert.equal((await call(`/v1/connect/apps/${appId}?redirect_uri=x`)).status, 404)
  const kept = await db.prepare('select app_id, app_name from agents where public_key = ?').get<{ app_id: string; app_name: string }>('GEXISTINGAGENTKEY')
  assert.equal(kept?.app_name, 'Trips')
})
