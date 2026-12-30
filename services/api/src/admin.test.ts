import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { adminApi } from './admin.ts'
import { hashPassword, passwordProblem, verifyPassword } from './admin-auth.ts'
import type { Config } from './config.ts'
import { openDb } from './db.ts'
import type { Chain } from './stellar.ts'

const FIRST = 'Correct-Horse-Battery-9'

async function setup(extra: Partial<Config> = {}) {
  const db = await openDb({ dataDir: mkdtempSync(join(tmpdir(), 'oryne-admin-')) })
  const config = { adminEmail: 'boss@example.com', adminPasswordHash: await hashPassword(FIRST), ...extra } as unknown as Config
  const chain = { network: { decimals: 7 } } as unknown as Chain
  const app = new Hono()
  // As in the real app, errors are answered as JSON.
  app.onError((error, c) => (error instanceof HTTPException ? c.json({ error: error.message }, error.status) : c.json({ error: String(error) }, 500)))
  app.route('/v1/admin', adminApi(config, db, chain)!)
  const call = (path: string, init: { token?: string; body?: unknown; method?: string } = {}) =>
    app.request(`/v1/admin${path}`, {
      method: init.method ?? (init.body === undefined ? 'GET' : 'POST'),
      headers: { 'content-type': 'application/json', ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
    })
  const login = async (email: string, password: string) => {
    const response = await call('/login', { body: { email, password } })
    return { response, data: (await response.json()) as { token: string; role: string; mustChange: boolean } }
  }
  return { call, login, db }
}

test('a password is only ever kept as a salted hash that verifies', async () => {
  const stored = await hashPassword('a good long password')
  assert.match(stored, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/)
  assert.equal(await verifyPassword('a good long password', stored), true)
  assert.equal(await verifyPassword('another password!', stored), false)
  assert.equal(await verifyPassword('anything', 'not a hash'), false)
  assert.notEqual(await hashPassword('a good long password'), stored)
  assert.ok(passwordProblem('short'))
  assert.equal(passwordProblem('long enough to be fine'), null)
})

test('the first superadmin is created from the environment and signs in with email and password', async () => {
  const { login, call } = await setup()
  assert.equal((await call('/overview')).status, 401)
  assert.equal((await login('boss@example.com', 'wrong password here')).response.status, 401)
  assert.equal((await login('nobody@example.com', FIRST)).response.status, 401)
  const { response, data } = await login('Boss@Example.com', FIRST)
  assert.equal(response.status, 200)
  assert.equal(data.role, 'superadmin')
  assert.equal(data.mustChange, true)
})

test('the first password has to be replaced before anything else', async () => {
  const { login, call } = await setup()
  const { data } = await login('boss@example.com', FIRST)
  assert.equal((await call('/overview', { token: data.token })).status, 403)
  assert.equal((await call('/me', { token: data.token })).status, 200)
  assert.equal((await call('/password', { token: data.token, body: { current: 'wrong wrong wrong', next: 'A-brand-new-password-1' } })).status, 400)
  assert.equal((await call('/password', { token: data.token, body: { current: FIRST, next: 'short' } })).status, 400)
  assert.equal((await call('/password', { token: data.token, body: { current: FIRST, next: 'A-brand-new-password-1' } })).status, 200)
  assert.equal((await call('/overview', { token: data.token })).status, 200)
  // The old password no longer works, the new one does, and it is not asked for again.
  assert.equal((await login('boss@example.com', FIRST)).response.status, 401)
  const again = await login('boss@example.com', 'A-brand-new-password-1')
  assert.equal(again.data.mustChange, false)
})

test('signing out ends the session, and repeated wrong passwords are slowed down', async () => {
  const { login, call } = await setup()
  const { data } = await login('boss@example.com', FIRST)
  await call('/logout', { token: data.token, body: {} })
  assert.equal((await call('/me', { token: data.token })).status, 401)
  let last = 0
  for (let i = 0; i < 12; i++) last = (await login('boss@example.com', `wrong password ${i}`)).response.status
  assert.equal(last, 429)
})

test('only a superadmin adds admins, and the last superadmin stays', async () => {
  const { login, call } = await setup()
  const boss = (await login('boss@example.com', FIRST)).data.token
  await call('/password', { token: boss, body: { current: FIRST, next: 'A-brand-new-password-1' } })
  assert.equal((await call('/admins', { token: boss, body: { email: 'help@example.com', password: 'short' } })).status, 400)
  assert.equal((await call('/admins', { token: boss, body: { email: 'help@example.com', password: 'Temporary-pass-123' } })).status, 201)
  assert.equal((await call('/admins', { token: boss, body: { email: 'help@example.com', password: 'Temporary-pass-123' } })).status, 409)

  const helper = (await login('help@example.com', 'Temporary-pass-123')).data
  assert.equal(helper.role, 'admin')
  assert.equal(helper.mustChange, true)
  await call('/password', { token: helper.token, body: { current: 'Temporary-pass-123', next: 'Helper-own-password-7' } })
  assert.equal((await call('/overview', { token: helper.token })).status, 200)
  assert.equal((await call('/admins', { token: helper.token })).status, 403)
  assert.equal((await call('/admins', { token: helper.token, body: { email: 'x@example.com', password: 'Temporary-pass-123' } })).status, 403)

  assert.equal((await call('/admins/remove', { token: boss, body: { email: 'boss@example.com' } })).status, 400)
  assert.equal((await call('/admins/remove', { token: boss, body: { email: 'help@example.com' } })).status, 200)
  assert.equal((await call('/me', { token: helper.token })).status, 401)
})

test('the admin token still works for scripts when one is set', async () => {
  const token = 'x'.repeat(40)
  const { call } = await setup({ adminToken: token })
  assert.equal((await call('/overview', { token })).status, 200)
  assert.equal((await call('/overview', { token: 'y'.repeat(40) })).status, 401)
})
