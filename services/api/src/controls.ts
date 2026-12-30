import { HTTPException } from 'hono/http-exception'
import { getKv, setKv, type Db } from './db.ts'

/**
 * The emergency stop. A superadmin can stop payments, new wallets or card top-ups in seconds, without a
 * deploy, when something is wrong. What protects people is never stopped: owners can always pause or
 * remove an agent, change its limits and withdraw their money.
 *
 * This stops Oryne from settling payments. The wallets are the owners' own contracts, so it can't and
 * doesn't freeze anyone's money.
 */

export const switches = ['payments', 'wallets', 'topups'] as const
export type Switch = (typeof switches)[number]
export type Stopped = Record<Switch, boolean> & { message: string }

const KEY = 'controls'
/** How long a change takes to reach every request, in ms. */
const FRESH = 2000

const defaults: Record<Switch, string> = {
  payments: 'Oryne has paused payments for a moment. Nothing was charged. Try again soon.',
  wallets: 'New wallets are paused for a moment. Try again soon.',
  topups: 'Card top-ups are paused for a moment. Try again soon.',
}

export function createControls(db: Db) {
  let known: { at: number; value: Stopped } | undefined

  async function read(): Promise<Stopped> {
    if (known && Date.now() - known.at < FRESH) return known.value
    const saved = JSON.parse((await getKv(db, KEY)) ?? '{}') as Partial<Stopped>
    const value: Stopped = {
      payments: saved.payments === true,
      wallets: saved.wallets === true,
      topups: saved.topups === true,
      message: typeof saved.message === 'string' ? saved.message : '',
    }
    known = { at: Date.now(), value }
    return value
  }

  return {
    read,
    async set(change: Partial<Record<keyof Stopped, unknown>>) {
      known = undefined
      const next = { ...(await read()) }
      for (const name of switches) if (typeof change[name] === 'boolean') next[name] = change[name]
      if (typeof change.message === 'string') next.message = change.message.trim().slice(0, 200)
      await setKv(db, KEY, JSON.stringify(next))
      known = { at: Date.now(), value: next }
      return next
    },
    /** Why this is stopped, or null when it isn't. */
    async reason(name: Switch) {
      const state = await read()
      return state[name] ? state.message || defaults[name] : null
    },
    /** Throws 503 while this is stopped. */
    async check(name: Switch) {
      const reason = await this.reason(name)
      if (reason) throw new HTTPException(503, { message: reason })
    },
  }
}

export type Controls = ReturnType<typeof createControls>
