import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { completeConnection, connectWithOryne, ConnectError, type OryneAgent } from '@oryne/agent'

/**
 * A tiny app with "Connect with Oryne". Run it, open http://localhost:3000,
 * connect, and the app can pay for a service from your wallet, inside the
 * limits you approved. State is kept in memory; a real app keeps it per user
 * in its database (the agent secret especially).
 */

const PORT = Number(process.env.PORT ?? 3000)
const BASE = `http://localhost:${PORT}`
const CLIENT_ID = process.env.ORYNE_CLIENT_ID
const API_URL = process.env.ORYNE_API_URL // default: the hosted testnet API
const DASHBOARD_URL = process.env.ORYNE_DASHBOARD_URL // default: https://pay.oryne.org
const PAID_URL = process.env.PAID_URL ?? 'https://demo.oryne.org/quote'
if (!CLIENT_ID) {
  console.error('Set ORYNE_CLIENT_ID: register this app under Apps in the developer console first.')
  console.error(`Use ${BASE}/oryne/callback as its redirect address.`)
  process.exit(1)
}

type Pending = { secret: string; state: string }
const pending = new Map<string, Pending>() // by browser session
const connected = new Map<string, OryneAgent & { wallet: string }>()

const sessionOf = (cookie = '') => /sid=([\w-]+)/.exec(cookie)?.[1]
const page = (body: string) => `<!doctype html><meta charset="utf-8"><title>Connect example</title>
<body style="font:16px system-ui;max-width:34rem;margin:4rem auto;padding:0 1rem">${body}`

createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', BASE)
  let sid = sessionOf(request.headers.cookie)
  const headers: Record<string, string> = { 'content-type': 'text/html; charset=utf-8' }
  if (!sid) {
    sid = randomUUID()
    headers['set-cookie'] = `sid=${sid}; HttpOnly; SameSite=Lax; Path=/`
  }
  const redirect = (to: string) => {
    response.writeHead(302, { ...headers, location: to })
    response.end()
  }
  const send = (body: string) => {
    response.writeHead(200, headers)
    response.end(page(body))
  }

  if (url.pathname === '/connect') {
    // 1. Make an agent key for this user and send them to Oryne to approve its limits.
    const connection = connectWithOryne({
      clientId: CLIENT_ID,
      redirectUri: `${BASE}/oryne/callback`,
      perTx: '1', // most per payment, USDC
      budget: '10', // most per 30 days
      dashboardUrl: DASHBOARD_URL,
    })
    pending.set(sid, { secret: connection.secret, state: connection.state })
    return redirect(connection.url)
  }

  if (url.pathname === '/oryne/callback') {
    // 2. They approved (or declined). Check it came from our request, and get an agent that can pay.
    const waiting = pending.get(sid)
    if (!waiting) return send('<p>Start from <a href="/">the home page</a>.</p>')
    pending.delete(sid)
    try {
      connected.set(sid, completeConnection({ callbackUrl: url, state: waiting.state, secret: waiting.secret, apiUrl: API_URL }))
      return redirect('/')
    } catch (error) {
      const declined = error instanceof ConnectError && error.code === 'access_denied'
      return send(`<p>${declined ? 'You chose not to connect.' : (error as Error).message}</p><p><a href="/">Back</a></p>`)
    }
  }

  if (url.pathname === '/buy') {
    // 3. Pay for something from the user's wallet. Over the limit? It is refused, and nothing moves.
    const agent = connected.get(sid)
    if (!agent) return redirect('/')
    try {
      const result = await agent.fetch(PAID_URL)
      return send(`<p>Paid and got:</p><pre>${(await result.text()).replace(/</g, '&lt;')}</pre><p><a href="/">Back</a></p>`)
    } catch (error) {
      return send(`<p>Not paid: ${(error as Error).message}</p><p><a href="/">Back</a></p>`)
    }
  }

  const agent = connected.get(sid)
  send(
    agent
      ? `<h1>Connected</h1><p>Wallet <code>${agent.wallet.slice(0, 8)}…</code>. Limits: 1 USDC per payment, 10 per 30 days.</p>
         <p><a href="/buy">Pay for something</a></p>`
      : `<h1>Connect example</h1><p>This app can pay for things, only within limits you approve.</p>
         <p><a href="/connect"><button style="padding:.7rem 1.2rem;font:inherit">Connect with Oryne</button></a></p>`,
  )
}).listen(PORT, () => console.log(`Open ${BASE}`))
