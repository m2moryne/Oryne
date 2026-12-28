import { Keypair } from '@stellar/stellar-sdk'
import { OryneAgent } from './index.ts'

/**
 * "Connect with Oryne", for apps. Your app makes an agent key of its own and
 * sends the user to Oryne to approve it with limits. The user signs it onto
 * their wallet; the contract enforces the limits. You never see their money
 * or their keys, and they can pause or remove your app at any time.
 *
 *   const { url, secret, state } = connectWithOryne({ clientId, redirectUri, perTx: '2', budget: '50' })
 *   // store `secret` and `state` for this user, then send them to `url`
 *   // ...they approve, and Oryne sends them to redirectUri
 *   const agent = completeConnection({ callbackUrl, state, secret })
 *   await agent.fetch('https://paid.example.com/data')
 */

export const DEFAULT_DASHBOARD_URL = 'https://pay.oryne.org'

export type ConnectOptions = {
  /** Your app's client ID, from the developer console under Apps. */
  clientId: string
  /** Where Oryne sends the user afterwards. Must be one of the addresses registered for the app. */
  redirectUri: string
  /** Most the app can pay in one payment, in USDC. */
  perTx: string | number
  /** Most the app can pay per period, in USDC. */
  budget: string | number
  /** The period for the budget, in days. Defaults to 30. */
  windowDays?: number
  /** Stellar addresses the app may pay. Leave out to allow any service. */
  payees?: string[]
  /** Unix time (seconds) when the connection stops working. Leave out for no end date. */
  expiresAt?: number
  /** What to call this connection in the user's dashboard. Defaults to your app's name. */
  name?: string
  /** An unguessable value you keep per user and check on return. Made for you if left out. */
  state?: string
  /** Use a key you already made, instead of a new one. */
  secret?: string
  /** The dashboard address. Defaults to https://pay.oryne.org. */
  dashboardUrl?: string
}

export type Connection = {
  /** Send the user here. */
  url: string
  /** The new agent's secret key. Keep it server-side, per user; it is not stored anywhere else. */
  secret: string
  /** The agent's public key (G…). */
  publicKey: string
  /** Keep this and pass it to completeConnection to check the user came back from your request. */
  state: string
}

export type ConnectResult = {
  /** The user's wallet (C…). */
  wallet: string
  /** The agent key that was connected (G…). */
  agent: string
  /** The transaction that added it, when Oryne reports it. */
  tx?: string
}

/** The user said no, or the connection failed. `code` is "access_denied" when they declined. */
export class ConnectError extends Error {
  readonly code: string
  constructor(code: string, message?: string) {
    super(message ?? (code === 'access_denied' ? 'The user declined to connect their wallet' : `Connecting failed: ${code}`))
    this.name = 'ConnectError'
    this.code = code
  }
}

const AMOUNT = /^\d+(\.\d{1,7})?$/

function amount(value: string | number, field: string) {
  const text = String(value).trim()
  if (!AMOUNT.test(text) || Number(text) <= 0) throw new Error(`${field} must be a positive amount like "2" or "0.5"`)
  return text
}

function randomState() {
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Starts a connection: makes the agent key and the address to send the user to. */
export function connectWithOryne(options: ConnectOptions): Connection {
  if (!options.clientId) throw new Error('clientId is required')
  if (!options.redirectUri) throw new Error('redirectUri is required')
  const perTx = amount(options.perTx, 'perTx')
  const budget = amount(options.budget, 'budget')
  if (Number(perTx) > Number(budget)) throw new Error('perTx cannot exceed budget')
  const windowDays = options.windowDays ?? 30
  if (!(windowDays > 0)) throw new Error('windowDays must be positive')

  const keypair = options.secret ? Keypair.fromSecret(options.secret) : Keypair.random()
  const state = options.state ?? randomState()
  const url = new URL('/app/connect', options.dashboardUrl ?? DEFAULT_DASHBOARD_URL)
  const set = (key: string, value: string | undefined) => value && url.searchParams.set(key, value)
  set('client_id', options.clientId)
  set('redirect_uri', options.redirectUri)
  set('agent', keypair.publicKey())
  set('per_tx', perTx)
  set('budget', budget)
  set('window_days', String(windowDays))
  set('payees', options.payees?.join(','))
  set('expires', options.expiresAt ? String(Math.floor(options.expiresAt)) : undefined)
  set('name', options.name)
  set('state', state)
  return { url: url.toString(), secret: keypair.secret(), publicKey: keypair.publicKey(), state }
}

/**
 * Reads the address the user was sent back to. Throws ConnectError if they
 * declined, and a plain Error if `state` doesn't match what you stored, which
 * means the request didn't start from your app.
 */
export function parseConnectCallback(callbackUrl: string | URL, expectedState: string): ConnectResult {
  const params = new URL(callbackUrl, 'https://app.invalid').searchParams
  if (!expectedState || params.get('state') !== expectedState) {
    throw new Error('The state does not match: this did not start from your app')
  }
  const error = params.get('error')
  if (error) throw new ConnectError(error)
  const wallet = params.get('wallet')
  const agent = params.get('agent')
  if (!wallet || !agent) throw new ConnectError('invalid_response', 'Oryne did not return a wallet and agent')
  return { wallet, agent, tx: params.get('tx') ?? undefined }
}

/**
 * Finishes a connection and returns an agent that pays from the user's
 * wallet, inside the limits they approved. `secret` must be the one from
 * connectWithOryne for this user.
 */
export function completeConnection(options: {
  callbackUrl: string | URL
  state: string
  secret: string
  /** Oryne API address. Defaults like OryneAgent's. */
  apiUrl?: string
}): OryneAgent & { wallet: string } {
  const result = parseConnectCallback(options.callbackUrl, options.state)
  const agent = new OryneAgent({ secret: options.secret, apiUrl: options.apiUrl })
  if (agent.publicKey !== result.agent) throw new Error('The secret does not belong to the connected agent')
  return Object.assign(agent, { wallet: result.wallet })
}
