import { randomBytes } from 'node:crypto'
import { OryneAgent } from '@oryne/agent'
import { toBaseUnits } from '@oryne/core'
import { Keypair, StrKey } from '@stellar/stellar-sdk'
import { HTTPException } from 'hono/http-exception'
import { BOARDS } from './sources.ts'
import { createHunt, EXPLORER, type HuntRequest } from './hunt.ts'
import type { Llm } from './llm.ts'
import type { Owner } from './owner.ts'

/**
 * Runs: one job hunt each, with a live stream of what the agent does. Two kinds of wallet:
 *   demo  a fresh agent is connected to the demo wallet with the limits the visitor
 *         chose, and disconnected afterwards. The visitor approves on the page; the
 *         server signs approve_once as the demo wallet's owner.
 *   own   the visitor pastes the secret of an agent they connected at pay.oryne.org (Test
 *         mode). It's used for this run only and never stored. They approve in their
 *         Oryne dashboard, with their own passkey or Freighter.
 * Runs live in memory and are forgotten (with the CV in them) an hour after they start.
 */

const RUN_TTL_MS = 3_600_000
const MAX_ACTIVE = 4
const PER_IP_HOURLY = 6

export type RunEvent = Record<string, unknown> & { i: number; type: string; at: number }

export class Run {
  readonly id = randomBytes(9).toString('base64url')
  readonly created = Date.now()
  readonly events: RunEvent[] = []
  done = false
  cancelled = false
  pendingApproval?: { id: string }
  private waiters = new Set<() => void>()

  readonly mode: 'demo' | 'own'
  constructor(mode: 'demo' | 'own') {
    this.mode = mode
  }

  emit = (type: string, data: Record<string, unknown> = {}) => {
    this.events.push({ ...data, i: this.events.length, type, at: Date.now() / 1000 })
    for (const wake of this.waiters) wake()
    this.waiters.clear()
  }

  /** Events after `after`, waiting up to `timeoutMs` for one if there are none yet. */
  async wait(after: number, timeoutMs = 15_000) {
    if (this.events.length <= after && !this.done) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, timeoutMs)
        function done() {
          clearTimeout(timer)
          resolve()
        }
        this.waiters.add(done)
      })
    }
    return this.events.slice(after)
  }
}

export type RunsOptions = {
  apiUrl: string
  careerkitUrl: string
  careerkitAddress: string
  llm: Llm
  owner?: Owner
}

const fail = (message: string, status: 400 | 404 | 409 | 429 | 503 = 400): never => {
  throw new HTTPException(status, { message })
}

/** A USDC amount between low and high, as the API wants it. */
function amount(value: unknown, name: string, low: string, high: string) {
  const text = String(value ?? '').trim()
  if (!/^\d+(\.\d{1,7})?$/.test(text)) fail(`${name} must be a number`)
  const units = toBaseUnits(text)
  if (units < toBaseUnits(low) || units > toBaseUnits(high)) fail(`${name} must be between ${low} and ${high} USDC`)
  return String(Number(text))
}

export function createRuns(options: RunsOptions) {
  const { owner } = options
  const runs = new Map<string, Run>()
  const recent = new Map<string, number[]>()

  function get(id: string) {
    return runs.get(id) ?? fail('No such run (runs are forgotten after an hour)', 404)
  }

  function admit(ip: string) {
    const now = Date.now()
    for (const [id, run] of runs) {
      if (now - run.created > RUN_TTL_MS) {
        run.cancelled = true
        runs.delete(id)
      }
    }
    if ([...runs.values()].filter((run) => !run.done).length >= MAX_ACTIVE) fail('The demo is busy right now. Try again in a minute.', 429)
    const stamps = (recent.get(ip) ?? []).filter((at) => now - at < 3_600_000)
    if (stamps.length >= PER_IP_HOURLY) fail("That's the most runs per hour from one address. Try again later.", 429)
    stamps.push(now)
    recent.set(ip, stamps)
    if (recent.size > 10_000) for (const [key, times] of recent) if (!times.some((at) => now - at < 3_600_000)) recent.delete(key)
  }

  async function hunt(run: Run, request: HuntRequest, secret: string) {
    try {
      await createHunt({
        request,
        agentSecret: secret,
        apiUrl: options.apiUrl,
        careerkitUrl: options.careerkitUrl,
        careerkitAddress: options.careerkitAddress,
        llm: options.llm,
        emit: run.emit,
        onApproval: (payload) => (run.pendingApproval = payload as { id: string }),
        isCancelled: () => run.cancelled,
      }).run()
    } finally {
      run.pendingApproval = undefined
    }
  }

  async function runDemo(run: Run, request: HuntRequest, perTx: string, budget: string) {
    const agent = Keypair.random()
    let connected = false
    try {
      const status = await owner!.walletStatus()
      if (Number(status.balance ?? 0) < 50) await owner!.topUp('500')
      run.emit('setup', {
        text:
          `Connecting an agent to the demo wallet: ${perTx} USDC per payment, ${budget} USDC budget, ` +
          'may pay CareerKit only, expires in 3 hours. The wallet owner signs add_agent on Stellar.',
      })
      const tx = await owner!.connectAgent({
        publicKey: agent.publicKey(),
        name: `Job agent ${run.id.slice(0, 6)}`,
        perTx,
        budget,
        payees: [options.careerkitAddress],
        expiresAt: Math.floor(Date.now() / 1000) + 3 * 3600,
      })
      connected = true
      run.emit('wallet', { mode: 'demo', wallet: owner!.wallet, agent: agent.publicKey(), perTx, budget, tx, explorer: `${EXPLORER}${tx}` })
      await hunt(run, request, agent.secret())
    } catch (error) {
      console.error('Job hunt (demo) failed:', error)
      run.emit('error', { text: (error as Error).message || 'Something went wrong' })
    } finally {
      run.done = true
      run.emit('closed')
      // It expires on its own in 3 hours anyway.
      if (connected) await owner!.disconnectAgent(agent.publicKey()).catch((error) => console.warn('Job hunt: could not disconnect agent', error))
    }
  }

  async function runOwn(run: Run, request: HuntRequest, secret: string) {
    try {
      const me = await new OryneAgent({ secret, apiUrl: options.apiUrl }).me()
      if (me.network !== 'stellar-testnet') fail('This demo only runs Test mode agents (Stellar testnet).')
      const agent = me.agent as typeof me.agent & { payees?: string[] }
      if (agent.payees?.length && !agent.payees.includes(options.careerkitAddress)) {
        run.emit('note', { text: "Your agent's mandate doesn't list CareerKit as a payee, so the wallet will refuse every payment." })
      }
      run.emit('wallet', {
        mode: 'own',
        wallet: agent.wallet,
        agent: agent.publicKey,
        perTx: agent.perTx,
        budget: agent.budget,
        remaining: agent.remaining,
        balance: me.walletBalance,
      })
      await hunt(run, request, secret)
    } catch (error) {
      let text = (error as Error).message || 'Something went wrong'
      if (/401|nauthor|unknown agent/i.test(text)) text = "Oryne didn't recognise that agent secret. Check it's a Test mode agent."
      else console.error('Job hunt (own agent) failed:', error)
      run.emit('error', { text })
    } finally {
      run.done = true
      run.emit('closed')
    }
  }

  return {
    demoReady: !!owner,
    get,

    start(form: Record<string, unknown>, ip: string) {
      const cv = String(form.cv ?? '').trim()
      const role = String(form.role ?? '').trim()
      if (cv.length < 80) fail('Paste your CV (at least a few lines), or use the sample one.')
      if (role.length < 2 || role.length > 100) fail("Say what job you're looking for.")
      const list = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [])
      const services = list(form.services)
      if (!services.includes('search')) fail('The agent needs Job search to find anything.')
      const boards = list(form.boards).filter((b) => (BOARDS as string[]).includes(b))
      const request: HuntRequest = {
        cv: cv.slice(0, 15000),
        role,
        location: String(form.location ?? '').trim().slice(0, 60),
        boards: boards.length ? boards : BOARDS,
        services,
        maxLetters: Math.max(0, Math.min(Math.floor(Number(form.maxLetters ?? 3)) || 0, 5)),
      }

      if (form.mode === 'own') {
        const secret = String(form.agentSecret ?? '').trim()
        if (!StrKey.isValidEd25519SecretSeed(secret)) fail("That isn't an agent secret: it starts with S and is 56 characters.")
        admit(ip)
        const run = new Run('own')
        runs.set(run.id, run)
        void runOwn(run, request, secret)
        return run
      }

      if (!owner) fail("The demo wallet isn't set up on this server. Use your own agent instead.", 503)
      const perTx = amount(form.perTx ?? '1', 'Per-payment limit', '0.05', '10')
      const budget = amount(form.budget ?? '3', 'Budget', '0.05', '20')
      if (toBaseUnits(perTx) > toBaseUnits(budget)) fail("The per-payment limit can't be more than the budget.")
      admit(ip)
      const run = new Run('demo')
      runs.set(run.id, run)
      void runDemo(run, request, perTx, budget)
      return run
    },

    /** Approvals on the page, for the demo wallet only: the server signs as its owner. */
    async decide(runId: string, approvalId: string, approve: boolean) {
      const run = get(runId)
      if (run.mode !== 'demo' || !owner) fail("Approve it in your Oryne dashboard: it's your wallet.")
      if (run.pendingApproval?.id !== approvalId) fail("That approval isn't waiting any more.", 409)
      run.emit(approve ? 'approving' : 'declining', { id: approvalId })
      if (approve) {
        const tx = await owner!.approve(approvalId)
        run.emit('approved_onchain', { id: approvalId, tx, explorer: `${EXPLORER}${tx}` })
        return { ok: true, tx }
      }
      await owner!.decline(approvalId)
      return { ok: true }
    },

    cancel(runId: string) {
      get(runId).cancelled = true
    },
  }
}
