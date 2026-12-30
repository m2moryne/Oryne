/**
 * Client for the Oryne API (services/api). The session token from signing
 * in with Varial is kept in localStorage so a reload stays signed in.
 */

/** Test mode's API (Stellar testnet). VITE_ORYNE_API_URL wins; otherwise deployed builds use the hosted one and `npm run dev:web` a local one. */
export const TEST_API_URL =
  (import.meta.env.VITE_ORYNE_API_URL as string | undefined) ??
  (import.meta.env.PROD ? 'https://testnet-apiv1.oryne.org' : 'http://localhost:8787')

/**
 * Live mode's API (Stellar mainnet, real USDC).
 * VITE_ORYNE_LIVE_API_URL wins; otherwise deployed builds use the hosted one,
 * and `npm run dev:web` has no live mode so local work never touches mainnet.
 */
export const LIVE_API_URL =
  (import.meta.env.VITE_ORYNE_LIVE_API_URL as string | undefined) ||
  (import.meta.env.PROD ? 'https://apiv1.oryne.org' : null)

/** Test: testnet and test USDC. Live: mainnet and real USDC. Each has its own API, sign-in and data. */
export type Mode = 'test' | 'live'
const MODE_KEY = 'oryne.mode'

/** The mode this page load runs in. Live only once a live API is configured. */
export const MODE: Mode = (() => {
  try {
    return LIVE_API_URL && localStorage.getItem(MODE_KEY) === 'live' ? 'live' : 'test'
  } catch {
    return 'test'
  }
})()

/** Switches mode and reloads at `path`, so every request and session follows. */
export function switchMode(mode: Mode, path: string) {
  try {
    localStorage.setItem(MODE_KEY, mode)
  } catch {
    // Storage blocked: can't remember the mode across the reload.
  }
  window.location.assign(path)
}

/** The API this page load talks to. */
export const API_URL = MODE === 'live' && LIVE_API_URL ? LIVE_API_URL : TEST_API_URL

// Test keeps the original keys, so nobody is signed out by the switch arriving.
const suffix = MODE === 'live' ? '.mainnet' : ''
const TOKEN_KEY = `oryne.live.session${suffix}`

export type Session = { token: string; address: string; expiresAt: number }

export function loadSession(): Session | null {
  try {
    const session = JSON.parse(localStorage.getItem(TOKEN_KEY) ?? 'null') as Session | null
    return session && session.expiresAt * 1000 > Date.now() ? session : null
  } catch {
    return null
  }
}

export function saveSession(session: Session | null) {
  try {
    if (session) localStorage.setItem(TOKEN_KEY, JSON.stringify(session))
    else localStorage.removeItem(TOKEN_KEY)
  } catch {
    // Storage blocked: the session lasts until reload.
  }
}

const ACCOUNT_KEY = `oryne.live.account${suffix}`

/** The team account this person is working in, when it isn't their own. Sent as X-Oryne-Account. */
export function loadAccount(): string | null {
  try {
    return localStorage.getItem(ACCOUNT_KEY)
  } catch {
    return null
  }
}

export function saveAccount(account: string | null) {
  try {
    if (account) localStorage.setItem(ACCOUNT_KEY, account)
    else localStorage.removeItem(ACCOUNT_KEY)
  } catch {
    // Storage blocked: back to their own account on reload.
  }
}

const INFO_KEY = `oryne.live.info:${API_URL}`

/** The last /v1/info seen, so the sign-in page is ready before the API answers. */
export function loadInfo(): Info | null {
  try {
    return JSON.parse(localStorage.getItem(INFO_KEY) ?? 'null') as Info | null
  } catch {
    return null
  }
}

export function saveInfo(info: Info) {
  try {
    localStorage.setItem(INFO_KEY, JSON.stringify(info))
  } catch {
    // Storage blocked: the page waits for the API instead.
  }
}

export class ApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.status = status
  }
}

export type DebugTurn = { role: 'user' | 'assistant'; content: string }

/**
 * Asks the AI debugger about a wallet and streams its answer: `onText` gets
 * each chunk as it arrives. Resolves when the answer is complete; rejects with
 * an ApiError if it can't answer.
 */
export async function askDebugger(
  walletId: string,
  token: string,
  messages: DebugTurn[],
  onText: (chunk: string) => void,
  signal?: AbortSignal,
) {
  let response: Response
  try {
    response = await fetch(`${API_URL}/v1/wallets/${walletId}/debug`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ messages }),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new ApiError(`Can't reach the Oryne API right now. Try again in a minute.`, 0)
  }
  return readAnswer(response, onText)
}

/** One turn of a conversation with OryneAI, the website's assistant. */
export type AssistantTurn = { role: 'user' | 'assistant'; content: string }

/**
 * Asks OryneAI, the public assistant about Oryne, and streams its answer like
 * askDebugger. Always asks the testnet API: it needs no account, and the
 * answers are the same whichever network the visitor uses.
 */
export async function askOryneAI(messages: AssistantTurn[], onText: (chunk: string) => void, signal?: AbortSignal) {
  let response: Response
  try {
    response = await fetch(`${TEST_API_URL}/v1/assistant`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages }),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new ApiError(`Can't reach OryneAI right now. Try again in a minute.`, 0)
  }
  return readAnswer(response, onText)
}

/** Reads a streamed answer: `text` chunks, then `done`, or an `error` to throw. */
async function readAnswer(response: Response, onText: (chunk: string) => void) {
  if (!response.ok || !response.body) {
    const data = (await response.json().catch(() => ({}))) as { error?: string }
    throw new ApiError(data.error ?? `API error ${response.status}`, response.status)
  }

  // Server-sent events: blocks of "event: …" and "data: …" lines, separated by a blank line.
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += value.replace(/\r\n/g, '\n')
    let end: number
    while ((end = buffer.indexOf('\n\n')) !== -1) {
      const block = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      const event = /^event: (.*)$/m.exec(block)?.[1]
      const data = block
        .split('\n')
        .filter((line) => line.startsWith('data: '))
        .map((line) => line.slice(6))
        .join('\n')
      if (event === 'text') onText(JSON.parse(data) as string)
      else if (event === 'error') throw new ApiError(JSON.parse(data) as string, 200)
      else if (event === 'done') return
    }
  }
  throw new ApiError('The answer was cut off. Try again.', 0)
}

export async function api<T>(path: string, init: { method?: string; body?: unknown; token?: string } = {}): Promise<T> {
  let response: Response
  const account = init.token ? loadAccount() : null
  try {
    response = await fetch(`${API_URL}${path}`, {
      method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
      headers: {
        ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
        ...(account ? { 'x-oryne-account': account } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    })
  } catch {
    throw new ApiError(
      import.meta.env.PROD
        ? `Can't reach the Oryne API right now. It may be waking up; try again in a minute.`
        : `Can't reach the Oryne API at ${API_URL}. Is it running (npm run dev:api)?`,
      0,
    )
  }
  const data = (await response.json().catch(() => ({}))) as T & { error?: string }
  if (!response.ok) throw new ApiError(data.error ?? `API error ${response.status}`, response.status)
  return data
}

export type Info = {
  network: string
  networkPassphrase: string
  /** test or live; missing on older API builds. */
  mode?: Mode
  /** Soroban RPC the API uses. */
  rpcUrl?: string
  token: string
  sponsor: string
  /** Hash of the agent-wallet code new wallets are deployed from. */
  walletWasmHash: string
  facilitator: string
  faucet: string | null
  /** `email` is missing on older API builds. */
  auth: { freighter: boolean; google: boolean; github: boolean; email?: boolean; dev: boolean }
  /** Missing on older API builds. */
  features?: { aiDebugger: boolean; assistant?: boolean }
  /** What the server runs: the git commit it was built from, and when it started (Unix seconds). */
  build?: { commit: string | null; startedAt: number }
  /** Card top-ups with Paystack; null when off, missing on older API builds. */
  card?: CardInfo | null
  /** Who may create a wallet: anyone, or accounts let in from the admin site. Missing on older API builds. */
  access?: 'open' | 'invite'
  /** A first wallet is paid for by card before it's created; null when not. `available` is false until card payments are set up. */
  activation?: { usdc: string; available: boolean } | null
  /** False: one wallet per account. */
  multipleWallets?: boolean
}

export type CardInfo = { currency: string; rate: number; min: string; max: string }

/** A paid API in the service directory. */
export type ServiceListing = {
  id: string
  name: string
  description: string
  category: string
  url: string
  payTo: string
  price: string
  unit: string
  createdAt: number
  /** Payments settled to this payee through Oryne. */
  paidCalls: number
  lastPaidAt: number | null
}

/** Money into or out of a wallet: a card top-up, test USDC or a withdrawal. */
export type FundMovement = {
  id: string
  kind: 'card' | 'test' | 'withdrawal'
  amount: string
  status: 'pending' | 'completed' | 'failed' | 'review'
  charge: { amount: string; currency: string } | null
  counterparty: string | null
  reference: string | null
  txHash: string | null
  error: string | null
  createdAt: number
  completedAt: number | null
}

/** Which dashboard an account uses: the agent dashboard (owner) or the developer console (developer). */
export type AccountKind = 'owner' | 'developer'

export type Role = 'admin' | 'developer' | 'viewer'

/** How the signed-in person is working in someone else's account. */
export type Membership = {
  id: string
  account: string
  email: string
  role: Role
  status: 'invited' | 'active'
  label: { name: string; owner: string }
  createdAt: number
  acceptedAt: number | null
}

export type TeamMember = {
  id: string
  email: string
  role: Role
  status: 'invited' | 'active'
  createdAt: number
  acceptedAt: number | null
}

export type User = { provider: string; email?: string | null; name?: string | null; avatar?: string | null }

/** Varial users are their G… address; others are "google:…" / "github:…". */
export const isAccount = (subject: string) => /^G[A-Z2-7]{55}$/.test(subject)

/** Starts Google or GitHub sign-in; it comes back to `next` (the page it started from). */
export const oauthStart = (provider: 'google' | 'github', next = '/app') =>
  `${API_URL}/v1/auth/oauth/${provider}/start?next=${encodeURIComponent(next)}`

export type WalletSummary = {
  id: string
  owner: string
  owner_kind: 'account' | 'passkey'
  name: string
  tx_hash: string | null
  created_at: number
}

export type LiveAgent = {
  publicKey: string
  wallet: string
  name: string
  kind: string
  status: 'active' | 'paused' | 'removed'
  perTx: string
  budget: string
  windowDays: number
  expiresAt: number | null
  payees: string[]
  remaining?: string
  createdAt: number
  /** Set when the agent was connected through an app ("Connect with Oryne"). */
  app?: { id: string; name: string } | null
}

/** An app registered for "Connect with Oryne". */
export type RegisteredApp = {
  id: string
  name: string
  description: string
  website: string
  redirectUris: string[]
  createdAt: number
  connections: number
  /** The developer proved they control the website. */
  verified: boolean
  /** How to prove it: put `token` in the file, or in a DNS TXT record. */
  verification: { host: string; token: string; file: string; dns: string }
}

export type WalletDetail = WalletSummary & {
  token: string
  balance: string
  /** XLM the wallet holds (sent by mistake: agents spend USDC only). Missing on older API builds. */
  xlmBalance?: string
  /**
   * 1: a wallet from before recovery, the shared cap and rolling budgets, which it can never have. 2: has them.
   * Missing on older API builds, or while Stellar can't be asked.
   */
  contractVersion?: number
  /** The most all agents together can send in any period of windowDays. */
  cap?: { amount: string; windowDays: number; remaining: string } | null
  recovery?: { backupPasskey: boolean; address: string | null; pending: PendingRecovery | null } | null
  agents: LiveAgent[]
}

/** A change of owner the recovery address has started. */
export type PendingRecovery = {
  newOwner: string | null
  passkey: boolean
  readyAt: number
  expiresAt: number
}

export type LivePayment = {
  id: string
  wallet_id: string
  agent: string | null
  payee: string
  amount: string
  resource: string | null
  status: 'settled' | 'refused' | 'failed'
  reason: string | null
  tx_hash: string | null
  ledger: number | null
  approved_by_owner: number
  created_at: number
}

export type LiveApproval = {
  id: string
  wallet: string
  agent: string
  payee: string
  amount: string
  description: string
  resource: string | null
  reason: string | null
  status: string
  txHash: string | null
  createdAt: number
}

export type Intent =
  | { id: string; kind: string; mode: 'envelope'; xdr: string; networkPassphrase: string; signer?: string }
  | { id: string; kind: string; mode: 'passkey'; challenge: string; credentialIds: string[] }

export const explorerTx = (network: string, hash: string) =>
  `https://stellar.expert/explorer/${network === 'stellar-mainnet' ? 'public' : 'testnet'}/tx/${hash}`

export const explorerAccount = (network: string, address: string) =>
  `https://stellar.expert/explorer/${network === 'stellar-mainnet' ? 'public' : 'testnet'}/${address.startsWith('C') ? 'contract' : 'account'}/${address}`
