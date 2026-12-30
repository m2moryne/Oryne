/**
 * Fills a local testnet API with a believable demo account, for taking screenshots of the dashboard:
 * a funded wallet, two agents with limits, a dozen settled payments, a refused one, and one approval waiting.
 *
 * Needs the API running with DEV_LOGIN=1 (npm run dev:api) and the demo merchant (npm run dev:merchant).
 *   DEV_LOGIN=1 npm run dev:api
 *   npm run dev:merchant
 *   node scripts/demo-data.ts
 *
 * Prints the signed-in session as JSON. Put it in the browser's localStorage under `oryne.live.session`
 * (the page is then signed in as the demo owner) and open http://localhost:5173/app.
 * Everything here is testnet and throwaway; nothing is tied to a real person.
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { OryneAgent, PaymentRefusedError } from '@oryne/agent'
import { Keypair } from '@stellar/stellar-sdk'

const api = process.env.ORYNE_API_URL ?? 'http://localhost:8787'
const merchant = process.env.MERCHANT_URL ?? 'http://localhost:8788'
const log = (text: string) => console.error(text)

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

const session = await call<{ token: string; address: string; expiresAt: number }>('/v1/auth/dev', { body: { subject: `dev:demo${randomBytes(3).toString('hex')}` } })
const { token } = session

log('Creating the wallet…')
const wallet = await call<{ id: string }>('/v1/wallets', {
  token,
  body: { name: 'Main wallet', passkey: { publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'), credentialId } },
})
await call('/v1/faucet', { body: { to: wallet.id, amount: '400' } })

async function connect(name: string, kind: string, perTx: string, budget: string) {
  const key = Keypair.random()
  const intent = await call<Intent>(`/v1/wallets/${wallet.id}/agents`, {
    token,
    body: { publicKey: key.publicKey(), name, kind, perTx, budget, windowDays: 30 },
  })
  await call(`/v1/intents/${intent.id}/submit`, { token, body: signIntent(intent) })
  log(`Connected ${name}`)
  return new OryneAgent({ secret: key.secret(), apiUrl: api })
}

const research = await connect('Research agent', 'Research', '1', '20')
const claude = await connect('Claude', 'Other', '2', '50')

const buy = async (agent: OryneAgent, path: string) => {
  const response = await agent.fetch(`${merchant}${path}`)
  if (!response.ok) throw new Error(`${path}: ${response.status}`)
}

log('Paying…')
for (const path of ['/quote', '/search?q=stellar', '/search?q=x402', '/quote', '/search?q=approvals', '/search?q=mandates']) await buy(research, path)
for (const path of ['/quote', '/search?q=agent%20payments', '/search?q=usdc', '/quote']) await buy(claude, path)

log('A payment over the limit…')
for (const [agent, who] of [[research, 'research'], [claude, 'claude']] as const) {
  try {
    await agent.fetch(`${merchant}/report`)
    throw new Error(`${who}: expected a refusal`)
  } catch (error) {
    if (!(error instanceof PaymentRefusedError)) throw error
    if (who === 'claude') {
      const approval = await claude.requestApproval({
        payTo: error.requirements.payTo,
        amount: '30',
        description: 'A full research report on agent payments',
        resource: error.requirements.resource,
        reason: error.reason,
      })
      log(`Approval ${approval.id} is waiting for the owner`)
    }
  }
}

console.log(JSON.stringify({ session, wallet: wallet.id }))
