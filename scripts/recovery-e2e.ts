/**
 * Recovery, the shared cap and the backup passkey, end to end on Stellar testnet, against a local API:
 *
 *   DEV_LOGIN=1 npm run dev:api
 *   node scripts/recovery-e2e.ts
 *
 * The contract makes a recovery wait 7 days, so by default this checks that it can be started, cancelled and not
 * hurried. With a test build of the contract whose RECOVERY_DELAY is short (WALLET_WASM=… for the API, and
 * RECOVERY_DELAY=60 here, in seconds) it also completes one and signs with the new passkey.
 */
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { Keypair, TransactionBuilder, hash } from '@stellar/stellar-sdk'

const api = process.env.ORYNE_API_URL ?? 'http://localhost:8787'
const delay = Number(process.env.RECOVERY_DELAY ?? 0)

const ok = (text: string) => console.log(`  ✓ ${text}`)
const check = (condition: unknown, text: string) => {
  if (!condition) throw new Error(`Failed: ${text}`)
  ok(text)
}

async function request(path: string, init: { method?: string; body?: unknown; token?: string } = {}) {
  const response = await fetch(`${api}${path}`, {
    method: init.method ?? (init.body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', ...(init.token ? { authorization: `Bearer ${init.token}` } : {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  })
  return { status: response.status, data: (await response.json()) as any }
}
async function call(path: string, init: Parameters<typeof request>[1] = {}) {
  const { status, data } = await request(path, init)
  if (status >= 400) throw new Error(`${path}: ${data.error ?? status}`)
  return data
}
async function refused(path: string, init: Parameters<typeof request>[1], text: string) {
  const { status, data } = await request(path, init)
  check(status >= 400, `${text} (${status}: ${String(data.error).slice(0, 110)})`)
}

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest()
function newPasskey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const credentialId = randomBytes(16).toString('base64url')
  return {
    credentialId,
    body: { publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'), credentialId },
    sign(challenge: string) {
      const authenticatorData = Buffer.concat([sha256(Buffer.from('localhost')), Buffer.from([0x05, 0, 0, 0, 1])])
      const clientDataJSON = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: 'http://localhost:5173', crossOrigin: false }))
      const signature = sign('sha256', Buffer.concat([authenticatorData, sha256(clientDataJSON)]), privateKey)
      return {
        passkey: {
          authenticatorData: authenticatorData.toString('base64url'),
          clientDataJSON: clientDataJSON.toString('base64url'),
          signature: signature.toString('base64url'),
        },
      }
    },
  }
}
type Passkey = ReturnType<typeof newPasskey>

async function accountSession(keypair: Keypair) {
  await fetch(`https://friendbot.stellar.org/?addr=${keypair.publicKey()}`)
  const challenge = await call('/v1/auth/challenge', { body: { address: keypair.publicKey() } })
  const signature = Buffer.from(keypair.sign(Buffer.from(hash(Buffer.from(`Stellar Signed Message:\n${challenge.message}`))))).toString('base64')
  return (await call('/v1/auth/verify', { body: { nonce: challenge.nonce, signature } })).token as string
}

/** Prepares an owner action, signs it with a passkey or an account, and submits it. */
async function act(token: string, path: string, init: { method?: string; body?: unknown }, signer: Passkey | Keypair) {
  const intent = await call(path, { ...init, token })
  let signed: unknown
  if (signer instanceof Keypair) {
    if (intent.signer !== signer.publicKey()) throw new Error(`${path} wants ${intent.signer} to sign`)
    const tx = TransactionBuilder.fromXDR(intent.xdr, intent.networkPassphrase)
    tx.sign(signer)
    signed = { signedXdr: tx.toXDR() }
  } else {
    signed = signer.sign(intent.challenge)
  }
  return { intent, result: await request(`/v1/intents/${intent.id}/submit`, { body: signed, token }) }
}
async function acts(...args: Parameters<typeof act>) {
  const { intent, result } = await act(...args)
  if (result.status >= 400) throw new Error(`${args[1]}: ${result.data.error}`)
  return intent
}
const sleep = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000))

console.log('A wallet owned by a passkey')
const token = (await call('/v1/auth/dev', { body: { subject: `dev:${randomBytes(6).toString('hex')}` } })).token as string
const [first, backup, next] = [newPasskey(), newPasskey(), newPasskey()]
const wallet = (await call('/v1/wallets', { token, body: { name: 'Recovery test', passkey: first.body } })).id as string
const path = `/v1/wallets/${wallet}`
const view = () => call(path, { token })
let state = await view()
check(state.contractVersion === 2, `${wallet} runs version 2`)
check(state.cap === null && state.recovery.address === null, 'no cap and no way back in yet')

const agent = Keypair.random().publicKey()
await acts(token, `${path}/agents`, { body: { publicKey: agent, name: 'A', perTx: '5', budget: '20', windowDays: 30 } }, first)
await acts(token, `${path}/cap`, { method: 'PUT', body: { amount: '8', windowDays: 7 } }, first)
state = await view()
check(state.cap.amount === '8' && state.cap.remaining === '8' && state.cap.windowDays === 7, 'cap of 8 USDC in any 7 days')
check(state.agents[0].remaining === '8', 'an agent with a budget of 20 can send 8')

let intent = await acts(token, `${path}/backup-passkey`, { method: 'PUT', body: backup.body }, first)
check(intent.credentialIds.length === 1, 'the backup is confirmed with the first passkey')
intent = await acts(token, `${path}/cap`, { method: 'PUT', body: { amount: '10', windowDays: 7 } }, backup)
check(intent.credentialIds.length === 2, 'the browser is offered both passkeys')
check((await view()).cap.amount === '10', 'the backup passkey can sign for the owner')
check((await act(token, `${path}/cap`, { method: 'DELETE' }, newPasskey())).result.status >= 400, 'any other passkey can not')

const recovery = Keypair.random()
const recoveryToken = await accountSession(recovery)
await refused(`${path}/recovery/start`, { token: recoveryToken, body: { newOwner: recovery.publicKey() } }, 'a stranger can not start')
await refused(`${path}/recovery-address`, { method: 'PUT', token, body: { address: wallet } }, 'the wallet can not be its own recovery address')
await acts(token, `${path}/recovery-address`, { method: 'PUT', body: { address: recovery.publicKey() } }, first)
check((await view()).recovery.address === recovery.publicKey(), 'recovery address set')
check((await call('/v1/recoveries', { token: recoveryToken })).wallets[0]?.id === wallet, 'the recovery account sees the wallet')
await refused(`${path}/recovery/start`, { token: recoveryToken, body: { newOwner: recovery.publicKey() } }, 'the recovery account can not name itself for a passkey wallet')
await refused(`${path}/withdraw`, { token: recoveryToken, body: { to: recovery.publicKey(), amount: '1' } }, 'the recovery account can not withdraw')
await refused(`${path}/recovery/complete`, { token, body: {} }, 'nothing to complete yet')

await acts(token, `${path}/recovery/start`, { body: { passkey: next.body } }, recovery)
state = await view()
check(state.recovery.pending.passkey && state.recovery.pending.readyAt > Date.now() / 1000, 'recovery started, waiting')
if (!delay) check(Math.abs(state.recovery.pending.readyAt - Date.now() / 1000 - 7 * 86_400) < 120, 'for 7 days')
await refused(`${path}/recovery/complete`, { token, body: {} }, 'it can not be hurried')
await acts(token, `${path}/recovery/cancel`, { method: 'POST' }, first)
check((await view()).recovery.pending === null, 'the owner cancelled it')

if (delay) {
  await acts(token, `${path}/recovery/start`, { body: { passkey: next.body } }, recovery)
  console.log(`  … waiting ${delay} s`)
  await sleep(delay + 15)
  await acts(token, `${path}/recovery/complete`, { body: {} }, recovery)
  state = await view()
  check(state.recovery.address === null && !state.recovery.backupPasskey && !state.recovery.pending, 'recovered; the old ways in are gone')
  intent = await acts(token, `${path}/cap`, { method: 'DELETE' }, next)
  check(intent.credentialIds.join() === next.credentialId, 'only the new passkey is asked for, and it works')
  for (const [old, name] of [[first, 'first'], [backup, 'backup']] as const) {
    check((await act(token, `${path}/recovery-address`, { method: 'DELETE' }, old)).result.status >= 400, `the old ${name} passkey no longer works`)
  }
  check((await view()).agents[0].remaining === '20', 'the agent kept its budget')
}

console.log('A wallet owned by a Stellar account')
const [owner, newOwner] = [Keypair.random(), Keypair.random()]
const ownerToken = await accountSession(owner)
const second = (await call('/v1/wallets', { token: ownerToken, body: { name: 'Account wallet' } })).id as string
await refused(`/v1/wallets/${second}/backup-passkey`, { method: 'PUT', token: ownerToken, body: backup.body }, 'no backup passkey without a first one')
await acts(ownerToken, `/v1/wallets/${second}/recovery-address`, { method: 'PUT', body: { address: recovery.publicKey() } }, owner)
await acts(recoveryToken, `/v1/wallets/${second}/recovery/start`, { body: { newOwner: newOwner.publicKey() } }, recovery)
check((await call(`/v1/wallets/${second}`, { token: ownerToken })).recovery.pending.newOwner === newOwner.publicKey(), 'the owner sees who it would go to')
if (delay) {
  console.log(`  … waiting ${delay} s`)
  await sleep(delay + 15)
  await acts(recoveryToken, `/v1/wallets/${second}/recovery/complete`, { body: {} }, recovery)
  const newToken = await accountSession(newOwner)
  check((await call('/v1/me', { token: newToken })).wallets[0]?.id === second, 'the new owner has the wallet in Oryne')
  await acts(newToken, `/v1/wallets/${second}/cap`, { method: 'PUT', body: { amount: '1' } }, newOwner)
  ok('and signs for it')
  await refused(`/v1/wallets/${second}`, { token: ownerToken }, 'the old owner no longer does')
}
console.log('\nRecovery end to end: OK')
