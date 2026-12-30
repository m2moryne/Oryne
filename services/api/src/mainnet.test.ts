import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Keypair } from '@stellar/stellar-sdk'
import { submitSigned } from '@oryne/core'
import { Hono } from 'hono'
import { channelKeys, createChannels } from './channels.ts'
import { createControls } from './controls.ts'
import { addKv, getKv, now, openDb } from './db.ts'
import { checkSponsored } from './facilitator.ts'
import { bucketOf, limits, rateLimit } from './rate-limit.ts'
import { stopGracefully } from './shutdown.ts'
import { sponsorBudget } from './stellar.ts'
import { createWebhooks } from './webhooks.ts'

/** What opening mainnet to everyone depends on: capacity, limits, the emergency stop, and honest payment results. */

const freshDb = () => openDb({ dataDir: mkdtempSync(join(tmpdir(), 'oryne-mainnet-')) })
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

test('fees added at the same moment are all counted, so the daily cap holds', async () => {
  const db = await freshDb()
  await Promise.all(Array.from({ length: 50 }, () => addKv(db, 'total', 7n)))
  assert.equal(await getKv(db, 'total'), '350')

  const budget = sponsorBudget(db, 0.00001) // 100 stroops
  await budget.check()
  await Promise.all(Array.from({ length: 10 }, () => budget.spent(10n)))
  await assert.rejects(() => budget.check(), /limit for network fees/)
})

/** An RPC that says every account asked about holds `xlm`, or doesn't exist. */
const rpcWith = (xlm: number | null) =>
  ({
    getLedgerEntries: async () => ({
      entries: xlm === null ? [] : [{ val: { account: () => ({ balance: () => BigInt(Math.round(xlm * 1e7)) }) } }],
    }),
    getAccount: async () => Promise.reject(new Error('the sponsor has no XLM to spare')),
  }) as never

const channelOptions = (count: number, serial = <T>(task: () => Promise<T>) => task(), xlm: number | null = 3) => ({
  rpc: rpcWith(xlm),
  network: {} as never,
  sponsor: Keypair.fromRawEd25519Seed(Buffer.alloc(32, 7)),
  serial,
  count,
  fundXlm: 3,
})

test('channel keys are the same after a restart, differ from each other, and are not the sponsor', () => {
  const { sponsor } = channelOptions(0)
  const keys = channelKeys(sponsor, 5).map((key) => key.publicKey())
  assert.deepEqual(keys, channelKeys(sponsor, 5).map((key) => key.publicKey()))
  assert.equal(new Set([...keys, sponsor.publicKey()]).size, 6)
})

test('channels settle side by side, but one channel never has two payments in flight', async () => {
  const channels = createChannels(channelOptions(3))
  await channels.maintain()
  const active = new Map<string, number>()
  let together = 0
  let most = 0
  await Promise.all(
    Array.from({ length: 12 }, () =>
      channels.run(async (source) => {
        const key = source.publicKey()
        active.set(key, (active.get(key) ?? 0) + 1)
        assert.equal(active.get(key), 1, 'two transactions on one account would clash')
        most = Math.max(most, ++together)
        await pause(5)
        together--
        active.set(key, 0)
      }),
    ),
  )
  assert.equal(most, 3)
  assert.deepEqual(channels.status(), { count: 3, busy: [0, 0, 0] })
})

test('a payment that fails does not block its channel', async () => {
  const channels = createChannels(channelOptions(1))
  await channels.maintain()
  await assert.rejects(() => channels.run(async () => Promise.reject(new Error('refused'))), /refused/)
  assert.equal(await channels.run(async () => 'next'), 'next')
})

test('without channels, payments go through the sponsor queue as before', async () => {
  let queued = 0
  const options = channelOptions(0, (task) => {
    queued++
    return task()
  })
  assert.equal(await createChannels(options).run(async (source) => source.publicKey()), options.sponsor.publicKey())
  assert.equal(queued, 1)
})

test('channels that could not be funded are never used: the sponsor settles instead', async () => {
  for (const xlm of [null, 1.05]) {
    const options = channelOptions(4, undefined, xlm)
    const channels = createChannels(options)
    await assert.rejects(() => channels.maintain(), /no XLM to spare/)
    assert.equal(channels.status().count, 0)
    assert.equal(await channels.run(async (source) => source.publicKey()), options.sponsor.publicKey())
  }
})

test('each address gets its own allowance, and it starts again every minute', async () => {
  let clock = 60_000 * 1000
  const app = new Hono()
  app.use('*', rateLimit(1, () => clock))
  app.all('*', (c) => c.text('ok'))
  const faucet = (address?: string) =>
    app.request('/v1/faucet', { method: 'POST', headers: address ? { 'x-forwarded-for': address } : {} })

  for (let i = 0; i < limits.faucet; i++) assert.equal((await faucet('1.1.1.1')).status, 200)
  const refused = await faucet('1.1.1.1')
  assert.equal(refused.status, 429)
  assert.equal(refused.headers.get('retry-after'), '60')
  assert.equal((await faucet('2.2.2.2')).status, 200)
  assert.equal((await app.request('/v1/info', { headers: { 'x-forwarded-for': '1.1.1.1' } })).status, 200)
  clock += 60_000
  assert.equal((await faucet('1.1.1.1')).status, 200)
  // The container's own health check and local development carry no address.
  for (let i = 0; i < limits.faucet + 5; i++) assert.equal((await faucet()).status, 200)
})

test('sign-in and new wallets are limited hardest; the card provider never is', () => {
  assert.equal(bucketOf('POST', '/v1/wallets'), 'signin')
  assert.equal(bucketOf('POST', '/v1/auth/email/verify'), 'signin')
  assert.equal(bucketOf('POST', '/v1/wallets/C1/withdraw'), 'write')
  assert.equal(bucketOf('POST', '/v1/x402/settle'), 'settle')
  assert.equal(bucketOf('GET', '/v1/wallets/C1'), 'read')
  assert.equal(bucketOf('POST', '/v1/paystack/webhook'), null)
})

test('the emergency stop stops one thing at a time, survives a restart, and can be lifted', async () => {
  const db = await freshDb()
  const controls = createControls(db)
  await controls.check('payments')
  await controls.set({ payments: true, message: 'Checking a report', nonsense: true } as never)
  await assert.rejects(() => controls.check('payments'), /Checking a report/)
  await controls.check('wallets')
  assert.equal(await createControls(db).reason('payments'), 'Checking a report')
  await controls.set({ payments: false, message: '' })
  await controls.check('payments')
})

const fakeTx = (validSeconds: number) =>
  ({ hash: () => Buffer.alloc(32, 1), timeBounds: { maxTime: String(Math.floor(Date.now() / 1000) + validSeconds) } }) as never

test('a payment that lands late, after network hiccups, is still reported as paid', async () => {
  let asked = 0
  const server = {
    sendTransaction: async () => ({ status: 'DUPLICATE' }),
    getTransaction: async () => {
      asked++
      if (asked === 1) return { status: 'NOT_FOUND' }
      if (asked === 2) throw new Error('fetch failed')
      return { status: 'SUCCESS', ledger: 9, resultXdr: { feeCharged: 123n } }
    },
  }
  const result = await submitSigned(server as never, fakeTx(60))
  assert.equal(result.ledger, 9)
  assert.equal(result.feeCharged, 123n)
  assert.equal(result.hash, '01'.repeat(32))
})

test('a transaction that failed on the ledger reports the fee it cost', async () => {
  const server = {
    sendTransaction: async () => ({ status: 'PENDING' }),
    getTransaction: async () => ({ status: 'FAILED', resultXdr: { feeCharged: 55n } }),
  }
  await assert.rejects(
    () => submitSigned(server as never, fakeTx(60)),
    (error: { feeCharged?: bigint }) => error.feeCharged === 55n,
  )
})

test('an endpoint that hangs does not hold up anyone else’s webhooks', async () => {
  const db = await freshDb()
  let arrived = 0
  const slow = createServer(() => {}) // never answers
  const quick = createServer((_request, response) => {
    arrived++
    response.end('ok')
  })
  const listen = (server: typeof slow) =>
    new Promise<number>((resolve) => server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port)))
  const [slowPort, quickPort] = [await listen(slow), await listen(quick)]
  try {
    const webhooks = createWebhooks(db, { allowLocal: true })
    await webhooks.add('slow', { url: `http://localhost:${slowPort}/`, events: ['payment.settled'] })
    await webhooks.add('quick', { url: `http://localhost:${quickPort}/`, events: ['payment.settled'] })
    for (let i = 0; i < 3; i++) await webhooks.emit('slow', 'payment.settled', { i })
    await pause(100)
    for (let i = 0; i < 3; i++) {
      await webhooks.emit('quick', 'payment.settled', { i })
      await pause(100)
    }
    assert.equal(arrived, 3)
    assert.ok(now())
  } finally {
    slow.closeAllConnections()
    slow.close()
    quick.closeAllConnections()
    quick.close()
  }
})

test('the sponsor only pays for USDC, and on mainnet only for wallets Oryne created', async () => {
  const db = await freshDb()
  await db
    .prepare('insert into wallets (id, owner, owner_kind, name, tx_hash, created_at) values (?, ?, ?, ?, ?, ?)')
    .run('CWALLET', 'google:1', 'passkey', 'Mine', 'hash', now())
  const on = (name: string) => ({ network: { name, token: 'CUSDC' } }) as never
  await checkSponsored(db, on('mainnet'), { asset: 'CUSDC', from: 'CWALLET' })
  await assert.rejects(() => checkSponsored(db, on('mainnet'), { asset: 'CUSDC', from: 'CSTRANGER' }), /Oryne wallets only/)
  await assert.rejects(() => checkSponsored(db, on('mainnet'), { asset: 'COTHER', from: 'CWALLET' }), /USDC only/)
  await assert.rejects(() => checkSponsored(db, on('testnet'), { asset: 'COTHER', from: 'CWALLET' }), /USDC only/)
  await checkSponsored(db, on('testnet'), { asset: 'CUSDC', from: 'CSTRANGER' })
})

test('stopping waits for a payment in progress, then closes the database and exits', async () => {
  let finish = () => {}
  const server = createServer((_request, response) => {
    finish = () => response.end('settled')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`
  const payment = fetch(url).then((response) => response.text())
  await pause(100)

  const happened: string[] = []
  const stop = stopGracefully(server, async () => void happened.push('database closed'), (code) => happened.push(`exit ${code}`))
  stop('SIGTERM')
  stop('SIGTERM')
  await pause(100)
  assert.deepEqual(happened, [], 'it must not exit while a payment is in progress')
  await assert.rejects(() => fetch(url))
  finish()
  assert.equal(await payment, 'settled')
  await pause(100)
  assert.deepEqual(happened, ['database closed', 'exit 0'])
})
