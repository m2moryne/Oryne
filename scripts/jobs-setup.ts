/**
 * One-time setup for the job hunt sample (/v1/jobs) on testnet. Safe to run again:
 * it reuses the JOBS_* values already in services/api/.env.
 *
 *   1. CareerKit's Stellar address, the one agents pay: funded by friendbot, with a
 *      trustline to the API's test USDC so it can receive it.
 *   2. The demo wallet: an owner account (as Freighter would be) signs in, deploys
 *      its agent-wallet contract and fills it with free test USDC.
 *
 * Needs the API running. Usage: ORYNE_API_URL=http://localhost:8787 npm run jobs-setup
 * Writes the JOBS_* lines to services/api/.env (or prints them with --print, for a server).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Asset, BASE_FEE, Horizon, Keypair, Operation, TransactionBuilder } from '@stellar/stellar-sdk'
import { createOwner } from '../services/api/src/jobs/owner.ts'

const api = (process.env.ORYNE_API_URL ?? 'http://localhost:8787').replace(/\/$/, '')
const envPath = fileURLToPath(new URL('../services/api/.env', import.meta.url))
const printOnly = process.argv.includes('--print')
const env = existsSync(envPath) ? readFileSync(envPath, 'utf8') : ''
const read = (key: string) => new RegExp(`^${key}=(\S+)`, 'm').exec(env)?.[1] ?? process.env[key]

const info = (await (await fetch(`${api}/v1/info`)).json()) as {
  network: string
  networkPassphrase: string
  tokenAsset: { code: string; issuer: string } | null
}
if (info.network !== 'stellar-testnet' || !info.tokenAsset) throw new Error('The job hunt runs on testnet only')
const usdc = new Asset(info.tokenAsset.code, info.tokenAsset.issuer)
const horizon = new Horizon.Server('https://horizon-testnet.stellar.org')

async function fund(keypair: Keypair) {
  await fetch(`https://friendbot.stellar.org/?addr=${keypair.publicKey()}`).catch(() => undefined)
}

// 1. CareerKit
const careerkitSecret = read('JOBS_CAREERKIT_SECRET')
const careerkit = careerkitSecret ? Keypair.fromSecret(careerkitSecret) : Keypair.random()
await fund(careerkit)
const account = await horizon.loadAccount(careerkit.publicKey())
const trusted = account.balances.some(
  (b) => 'asset_issuer' in b && b.asset_issuer === usdc.getIssuer() && b.asset_code === usdc.getCode(),
)
if (!trusted) {
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: info.networkPassphrase })
    .addOperation(Operation.changeTrust({ asset: usdc }))
    .setTimeout(60)
    .build()
  tx.sign(careerkit)
  await horizon.submitTransaction(tx)
}
console.log(`✓ CareerKit is paid at ${careerkit.publicKey()} (trustline to test ${usdc.getCode()})`)

// 2. The demo wallet
const ownerSecret = read('JOBS_OWNER_SECRET')
const ownerKey = ownerSecret ? Keypair.fromSecret(ownerSecret) : Keypair.random()
await fund(ownerKey)
let wallet = read('JOBS_WALLET')
if (!wallet) {
  const created = await createOwner(api, ownerKey.secret(), '').createWallet('Job hunt demo wallet')
  wallet = created.id
  console.log(`✓ Deployed the demo wallet ${wallet} (tx ${created.hash.slice(0, 12)}…)`)
} else {
  console.log(`✓ Demo wallet ${wallet} already exists`)
}
const owner = createOwner(api, ownerKey.secret(), wallet)
await owner.topUp('500')
console.log(`✓ Demo wallet holds ${(await owner.walletStatus()).balance} test USDC`)

const values: Record<string, string> = {
  JOBS_CAREERKIT_ADDRESS: careerkit.publicKey(),
  JOBS_CAREERKIT_SECRET: careerkit.secret(),
  JOBS_OWNER_SECRET: ownerKey.secret(),
  JOBS_WALLET: wallet,
}
if (printOnly) {
  console.log('\nAdd these to the API environment on the server:')
  for (const [key, value] of Object.entries(values)) console.log(`${key}=${value}`)
} else {
  let next = env
  for (const [key, value] of Object.entries(values)) {
    const line = `${key}=${value}`
    next = new RegExp(`^${key}=.*$`, 'm').test(next) ? next.replace(new RegExp(`^${key}=.*$`, 'm'), line) : `${next.replace(/\n?$/, '\n')}${line}\n`
  }
  writeFileSync(envPath, next.replace(/^\n/, ''))
  console.log(`✓ Wrote the JOBS_* settings to ${envPath}`)
}
