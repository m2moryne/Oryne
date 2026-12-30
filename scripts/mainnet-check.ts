/**
 * Is mainnet ready to open to everyone? Reads the live API, Stellar and GitHub; changes nothing.
 *
 *   node scripts/mainnet-check.ts
 *
 * Exits 1 while something that must be done first is missing. What a script can't see (the audit, legal
 * advice, backups) is listed at the end. See deploy/docker/RUNBOOK.md.
 */
import { createHash } from 'node:crypto'

const API = process.env.ORYNE_MAINNET_API ?? 'https://apiv1.oryne.org'
const HORIZON = 'https://horizon.stellar.org'
/** What one mainnet payment is assumed to cost the sponsor, in XLM. Replace it once real payments are measured. */
const XLM_PER_PAYMENT = Number(process.env.XLM_PER_PAYMENT ?? 0.05)

type Info = {
  network: string
  sponsor: string
  walletWasmHash: string
  access: string
  capacity?: number
  stopped?: { payments: boolean; wallets: boolean; topups: boolean }
  auth: Record<string, boolean>
  activation: unknown
}

const json = async <T>(url: string) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { 'user-agent': 'oryne-mainnet-check' } })
  return { status: response.status, body: (await response.json().catch(() => ({}))) as T }
}

let blocking = 0
const say = (ok: boolean | 'warn', what: string, detail: string) => {
  if (ok === false) blocking++
  console.log(`${ok === true ? '✅' : ok === 'warn' ? '⚠️ ' : '❌'} ${what}: ${detail}`)
}

const { body: info } = await json<Info>(`${API}/v1/info`)
if (info.network !== 'stellar-mainnet') throw new Error(`${API} is ${info.network}, not mainnet`)

const { status, body: ready } = await json<{ checks?: Record<string, boolean> }>(`${API}/v1/ready`)
say(
  status === 200,
  'API ready',
  status === 200 ? 'database, Stellar, fee allowance and payments are all fine' : ready.checks ? JSON.stringify(ready.checks) : `HTTP ${status}`,
)

const build = await fetch('https://github.com/m2moryne/Oryne/releases/download/contracts-latest/agent_wallet.wasm').catch(() => null)
const latest = build?.ok ? createHash('sha256').update(Buffer.from(await build.arrayBuffer())).digest('hex') : null
if (!latest) say(false, 'Wallet contract', 'could not download the latest build to compare')
else
  say(
    info.walletWasmHash === latest,
    'Wallet contract',
    info.walletWasmHash === latest
      ? 'new wallets use the latest build'
      : `new wallets use an older build (${info.walletWasmHash.slice(0, 8)}), the latest is ${latest.slice(0, 8)}: upload and pin it`,
  )

const capacity = info.capacity ?? 1
say(capacity >= 10, 'Capacity', `${capacity} payment${capacity === 1 ? '' : 's'} at a time${capacity >= 10 ? '' : ': set CHANNEL_ACCOUNTS=10 or more'}`)

const { body: account } = await json<{ balances?: Array<{ asset_type: string; balance: string }> }>(`${HORIZON}/accounts/${info.sponsor}`)
const xlm = Number(account.balances?.find((entry) => entry.asset_type === 'native')?.balance ?? 0)
say(xlm >= 500, 'Fee sponsor', `${xlm.toFixed(1)} XLM, enough for about ${Math.floor(xlm / XLM_PER_PAYMENT)} payments at ${XLM_PER_PAYMENT} XLM each${xlm >= 500 ? '' : ': keep 500 or more'}`)

say(!info.auth.dev, 'Test login', info.auth.dev ? 'DEV_LOGIN is on: anyone can sign in as anyone' : 'off')
say(info.auth.google && info.auth.github && info.auth.email, 'Sign-in', Object.entries(info.auth).filter(([, on]) => on).map(([name]) => name).join(', '))
say(info.stopped && !Object.values(info.stopped).some((value) => value === true) ? true : 'warn', 'Emergency stop', info.stopped ? (Object.values(info.stopped).some((value) => value === true) ? 'something is stopped right now' : 'available, nothing stopped') : 'not in this build')
say(info.activation ? true : 'warn', 'First-wallet deposit', info.activation ? 'on' : 'off: once open, anyone can create wallets at our cost (rate limits and the daily cap still apply)')
console.log(`   Access is ${info.access === 'open' ? 'OPEN: anyone can create a wallet' : 'invite-only (LIVE_ACCESS)'}`)

console.log(`
A script can't check these. Confirm each one:
  - the contract audit is done, and the audited build is the one pinned above
  - terms, privacy and licensing for handling real USDC have been reviewed by a lawyer
  - a backup has been restored once, from start to finish (RUNBOOK.md)
  - SPONSOR_DAILY_XLM fits the payments expected in a day
  - STELLAR_RPC_URL is a paid provider, not the public endpoint
  - someone gets the monitor's alerts, day and night`)
console.log(blocking ? `\n${blocking} thing${blocking === 1 ? '' : 's'} to fix before opening.` : '\nNothing the script can see is in the way.')
process.exit(blocking ? 1 : 0)
