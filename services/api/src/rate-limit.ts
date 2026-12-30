import type { MiddlewareHandler } from 'hono'

/**
 * Limits how often one address may call the API, so a single client (a runaway agent, a script, a guesser)
 * can't slow it down for everyone. Counted per minute, in memory: there is exactly one API per network.
 *
 * nginx sets X-Forwarded-For to the real client address. Without that header (local development, the
 * container's own health check) nothing is limited.
 */

type Bucket = 'signin' | 'write' | 'settle' | 'faucet' | 'read'

/** Requests a minute, per address. A busy merchant settles many payments from one address, so that one is roomy. */
export const limits: Record<Bucket, number> = { signin: 30, faucet: 10, write: 120, read: 600, settle: 1200 }

export function bucketOf(method: string, path: string): Bucket | null {
  // Paystack's own calls: signed, and a refused one would delay someone's money.
  if (path === '/v1/paystack/webhook' || method === 'OPTIONS') return null
  if (path.startsWith('/v1/x402/')) return 'settle'
  if (path === '/v1/faucet') return 'faucet'
  if (path.startsWith('/v1/auth/') || (method === 'POST' && path === '/v1/wallets')) return 'signin'
  return method === 'GET' || method === 'HEAD' ? 'read' : 'write'
}

/** `scale` multiplies every limit (RATE_LIMIT_SCALE); 0 turns limiting off. */
export function rateLimit(scale = 1, clock: () => number = Date.now): MiddlewareHandler {
  let minute = 0
  let counts = new Map<string, number>()
  return async (c, next) => {
    const address = c.req.header('x-forwarded-for')?.split(',')[0]?.trim()
    const bucket = address && scale > 0 ? bucketOf(c.req.method, c.req.path) : null
    if (!bucket) return next()
    const at = clock()
    const current = Math.floor(at / 60_000)
    if (current !== minute) {
      minute = current
      counts = new Map()
    }
    const key = `${bucket} ${address}`
    const count = (counts.get(key) ?? 0) + 1
    counts.set(key, count)
    if (count > limits[bucket] * scale) {
      const wait = Math.max(1, Math.ceil(((current + 1) * 60_000 - at) / 1000))
      c.header('retry-after', String(wait))
      return c.json({ error: `Too many requests. Try again in ${wait} seconds.` }, 429)
    }
    return next()
  }
}
