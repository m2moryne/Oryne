import { createHash } from 'node:crypto'
import { Keypair, TransactionBuilder } from '@stellar/stellar-sdk'

/**
 * The owner's side of the job hunt's demo wallet. On pay.oryne.org an owner signs
 * with a passkey or Freighter; for the public demo the owner is a Stellar
 * account whose key this server holds (as Freighter would), so a visitor can
 * watch the whole flow without signing up: connect an agent with a mandate,
 * approve a payment the mandate refused, disconnect the agent.
 *
 * It goes through the public API like any owner, and every step is a
 * transaction the owner signs: the wallet contract enforces the mandate.
 */

type Intent = { id: string; mode: string; xdr: string; networkPassphrase: string }

export function createOwner(apiUrl: string, secret: string, wallet: string) {
  const keypair = Keypair.fromSecret(secret)
  const base = apiUrl.replace(/\/$/, '')
  let token: Promise<string> | undefined
  // Owner transactions share one account sequence: build and submit them one at a time.
  let queue: Promise<unknown> = Promise.resolve()

  async function call<T>(path: string, init: { method?: string; body?: unknown; auth?: boolean } = {}, retry = true): Promise<T> {
    const auth = init.auth ?? true
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (auth) headers.authorization = `Bearer ${await signIn()}`
    const response = await fetch(`${base}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(90_000),
    })
    if (response.status === 401 && auth && retry) {
      token = undefined
      return call(path, init, false)
    }
    const data = (await response.json().catch(() => ({}))) as T & { error?: string }
    if (!response.ok) throw new Error(`${path}: ${data.error ?? response.status}`)
    return data
  }

  /** Signs in as Freighter does: signs the API's challenge as a SEP-53 message. */
  function signIn() {
    token ??= (async () => {
      const challenge = await call<{ message: string; nonce: string }>('/v1/auth/challenge', {
        method: 'POST',
        body: { address: keypair.publicKey() },
        auth: false,
      })
      const digest = createHash('sha256').update(`Stellar Signed Message:\n${challenge.message}`).digest()
      const signature = Buffer.from(keypair.sign(digest)).toString('base64')
      const verified = await call<{ token: string }>('/v1/auth/verify', {
        method: 'POST',
        body: { nonce: challenge.nonce, signature },
        auth: false,
      })
      return verified.token
    })().catch((error) => {
      token = undefined
      throw error
    })
    return token
  }

  /** Asks the API for an intent (the transaction it built), signs it, and submits it. */
  function intent(path: string, method = 'POST', body?: unknown) {
    const next = queue.then(async () => {
      const built = await call<Intent>(path, { method, body })
      if (built.mode !== 'envelope') throw new Error(`Expected an envelope intent, got ${built.mode}`)
      const tx = TransactionBuilder.fromXDR(built.xdr, built.networkPassphrase)
      tx.sign(keypair)
      return call<{ hash: string }>(`/v1/intents/${built.id}/submit`, { method: 'POST', body: { signedXdr: tx.toXDR() } })
    })
    queue = next.catch(() => undefined)
    return next
  }

  return {
    wallet,

    /** Deploys a new wallet contract for this owner (setup only). */
    createWallet: (name: string) => call<{ id: string; hash: string }>('/v1/wallets', { method: 'POST', body: { name } }),

    walletStatus: () => call<{ balance?: string }>(`/v1/wallets/${wallet}`),

    /** Testnet only: free test USDC from the Oryne faucet. */
    topUp: (amount = '500') => call('/v1/faucet', { method: 'POST', body: { to: wallet, amount }, auth: false }),

    /** add_agent(key, policy) on the wallet contract. Returns the transaction hash. */
    async connectAgent(input: { publicKey: string; name: string; perTx: string; budget: string; payees: string[]; expiresAt: number }) {
      const { hash } = await intent(`/v1/wallets/${wallet}/agents`, 'POST', { ...input, kind: 'Job hunting', windowDays: 1 })
      return hash
    },

    disconnectAgent: (publicKey: string) => intent(`/v1/wallets/${wallet}/agents/${publicKey}`, 'DELETE'),

    /** approve_once on the wallet contract: lets this one payment through. Returns the transaction hash. */
    async approve(approvalId: string) {
      const { hash } = await intent(`/v1/approvals/${approvalId}/approve`)
      return hash
    },

    decline: (approvalId: string) => call(`/v1/approvals/${approvalId}/decline`, { method: 'POST' }),
  }
}

export type Owner = ReturnType<typeof createOwner>
