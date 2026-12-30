/**
 * How many payments Oryne settles at once. Connects AGENTS agents to a throwaway wallet, then makes PAYMENTS payments
 * from them all at the same moment and reports how long it took.
 *
 *   DEV_LOGIN=1 npm run dev:api            (CHANNEL_ACCOUNTS=4 to try the channel accounts)
 *   npm run dev:merchant
 *   AGENTS=8 PAYMENTS=24 node scripts/load.ts
 *
 * Testnet only, throwaway account.
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { OryneAgent } from '@oryne/agent'
import { Keypair } from '@stellar/stellar-sdk'

const api = process.env.ORYNE_API_URL ?? 'http://localhost:8787'
const merchant = process.env.MERCHANT_URL ?? 'http://localhost:8788'

async function call<T>(path: string, init: { method?: string; body?: unknown; token?: string } = {}): Promise<T> {
  const response = await fetch(`${api}${path}`, {
    method: init.method ?? (init.body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  })
  const data = (await response.json()) as T & { error?: string }
  if (!response.ok) throw new Error(`${path}: ${data.error ?? response.status}`)
  return data
}

type Intent = { id: string; mode: 'passkey'; challenge: string; credentialIds: string[] }

// A software passkey, signing exactly what navigator.credentials.get() would.
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const credentialId = randomBytes(16).toString('base64url')
const sha256 = (data: Buffer) => createHash('sha256').update(data).digest()
function signIntent(intent: Intent) {
  const authenticatorData = Buffer.concat([sha256(Buffer.from('localhost')), Buffer.from([0x05, 0, 0, 0, 1])])
  const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: intent.challenge, origin: 'http://localhost:5173', crossOrigin: false }))
  const signature = sign('sha256', Buffer.concat([authenticatorData, sha256(clientDataJSON)]), privateKey)
  return {
    passkey: {
      authenticatorData: authenticatorData.toString('base64url'),
      clientDataJSON: clientDataJSON.toString('base64url'),
      signature: signature.toString('base64url'),
    },
  }
}

const AGENTS = Number(process.env.AGENTS ?? 8)
const PAYMENTS = Number(process.env.PAYMENTS ?? 24)

const info = await call<{ capacity?: number; network: string }>('/v1/info')
if (info.network !== 'stellar-testnet') throw new Error('The load test is for testnet only')
console.log(`API capacity: ${info.capacity ?? 1}; ${AGENTS} agents, ${PAYMENTS} payments`)

const session = await call<{ token: string }>('/v1/auth/dev', { body: { subject: `dev:load${randomBytes(3).toString('hex')}` } })
const { token } = session
const wallet = await call<{ id: string }>('/v1/wallets', {
  token,
  body: { name: 'Load test', passkey: { publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'), credentialId } },
})
await call('/v1/faucet', { body: { to: wallet.id, amount: '200' } })

const agents: OryneAgent[] = []
for (let i = 0; i < AGENTS; i++) {
  const key = Keypair.random()
  const intent = await call<Intent>(`/v1/wallets/${wallet.id}/agents`, {
    token,
    body: { publicKey: key.publicKey(), name: `Load ${i + 1}`, kind: 'Other', perTx: '1', budget: '50', windowDays: 30 },
  })
  await call(`/v1/intents/${intent.id}/submit`, { token, body: signIntent(intent) })
  agents.push(new OryneAgent({ secret: key.secret(), apiUrl: api }))
}
console.log('Agents ready; paying…')

const started = Date.now()
const results = await Promise.allSettled(
  Array.from({ length: PAYMENTS }, async (_, index) => {
    const at = Date.now()
    const response = await agents[index % agents.length].fetch(`${merchant}/quote`)
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return Date.now() - at
  }),
)
const seconds = (Date.now() - started) / 1000
const done = results.filter((result): result is PromiseFulfilledResult<number> => result.status === 'fulfilled')
const failed = results.length - done.length
const times = done.map((result) => result.value).sort((a, b) => a - b)
console.log(`${done.length} of ${PAYMENTS} paid in ${seconds.toFixed(1)} s: ${(done.length / seconds).toFixed(2)} payments a second`)
if (times.length) console.log(`each took ${(times[0] / 1000).toFixed(1)} s at best, ${(times[Math.floor(times.length / 2)] / 1000).toFixed(1)} s typical, ${(times[times.length - 1] / 1000).toFixed(1)} s at worst`)
if (failed) console.log(`${failed} failed: ${[...new Set(results.filter((r) => r.status === 'rejected').map((r) => String((r as PromiseRejectedResult).reason).slice(0, 80)))].join(' | ')}`)
