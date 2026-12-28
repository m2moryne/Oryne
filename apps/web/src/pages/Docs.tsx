import { ArrowLeft, ArrowRight, ArrowUpRight, Link2 } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom'
import { CodeBlock } from '../app/dev/devUi'
import { Button } from '../components/Button'
import { Icon } from '../components/Icon'
import { Container } from '../components/Section'
import { usePageMeta } from '../hooks/usePageMeta'
import { cn } from '../lib/cn'
import { docsNav, publicPages } from '../lib/seo'

/**
 * Developer documentation, one page per section (/docs/<section>), for the published packages: @oryne/agent, oryne (Python), @oryne/mcp,
 * @oryne/merchant and @oryne/core. Everything here matches the code on npm;
 * when a package's API changes, change it here too.
 */

const API = 'https://testnet-apiv1.oryne.org'
const FACILITATOR = `${API}/v1/x402`
const REPO = 'https://github.com/m2moryne/Oryne'

/* ------------------------------------------------------------------ */
/* Building blocks                                                     */
/* ------------------------------------------------------------------ */

/** A heading you can link to: hover shows a link icon that copies the URL. */
function Anchor({ id, level, page, children }: { id: string; level: 2 | 3; page?: boolean; children: ReactNode }) {
  const Tag = page ? 'h1' : level === 2 ? 'h2' : 'h3'
  const copy = () => {
    const url = `${location.origin}${location.pathname}#${id}`
    history.replaceState(null, '', `#${id}`)
    navigator.clipboard?.writeText(url).catch(() => {})
  }
  return (
    <Tag
      id={id}
      className={cn(
        'group flex items-center gap-2',
        page
          ? 'text-4xl tracking-[-0.035em] md:text-5xl'
          : level === 2
            ? 'mt-20 text-3xl tracking-[-0.03em] first:mt-0 md:text-4xl'
            : 'mt-12 text-xl tracking-[-0.02em]',
      )}
    >
      {children}
      <button
        type="button"
        onClick={copy}
        aria-label="Copy link to this section"
        className="text-muted opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
      >
        <Icon icon={Link2} size={level === 2 ? 18 : 15} />
      </button>
    </Tag>
  )
}

function P({ children }: { children: ReactNode }) {
  return <p className="mt-4 max-w-[68ch] leading-relaxed text-muted">{children}</p>
}

/** Inline code. */
function C({ children }: { children: ReactNode }) {
  return <code className="bg-code px-1.5 py-0.5 font-mono text-[0.85em] text-charcoal">{children}</code>
}

function Code(props: { code?: string; samples?: Record<string, string>; label?: string }) {
  return (
    <div className="mt-5 max-w-3xl">
      <CodeBlock {...props} />
    </div>
  )
}

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="mt-5 max-w-3xl overflow-x-auto border border-taupe/50">
      <table className="w-full text-left text-sm">
        <thead className="bg-code">
          <tr>
            {head.map((cell) => (
              <th key={cell} className="px-4 py-2.5 font-medium">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index} className="border-t border-taupe/50 align-top">
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className={cn('px-4 py-3 leading-relaxed', cellIndex > 0 && 'text-muted')}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Note({ children, tone = 'info' }: { children: ReactNode; tone?: 'info' | 'warn' }) {
  return (
    <div
      className={cn(
        'mt-5 max-w-3xl border-l-2 bg-code px-4 py-3 text-sm leading-relaxed',
        tone === 'warn' ? 'border-burgundy' : 'border-charcoal',
      )}
    >
      {children}
    </div>
  )
}

/** A method or function signature, then what it does. */
function Api({ signature, children }: { signature: string; children: ReactNode }) {
  return (
    <div className="mt-6 max-w-3xl border-t border-taupe/50 pt-5">
      <p className="font-mono text-sm">{signature}</p>
      <div className="text-sm [&>p]:mt-2 [&>p]:text-[0.9375rem]">{children}</div>
    </div>
  )
}

function Step({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <li className="relative mt-10 pl-12">
      <span className="absolute left-0 top-0 flex size-8 items-center justify-center border border-taupe font-mono text-xs">
        {n}
      </span>
      <h3 className="text-lg tracking-[-0.01em]">{title}</h3>
      {children}
    </li>
  )
}

function Ext({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 underline underline-offset-4">
      {children}
      <Icon icon={ArrowUpRight} size={13} />
    </a>
  )
}

/** The pages: each section of the docs, in the order of the sidebar. */
const pages: Record<string, () => ReactNode> = {
  introduction: () => (
    <>
            <Anchor id="introduction" level={2}>
              Introduction
            </Anchor>
            <P>
              Oryne gives each AI agent its own key to a wallet you own. The wallet is a Soroban smart contract on
              Stellar that holds USDC. When the agent pays, the contract checks the payment against that agent's{' '}
              <a href="/docs/mandates" className="underline underline-offset-4">mandate</a> (most per payment, budget per
              period, allowed payees, expiry) and refuses anything outside it. The agent never holds the money, and
              nothing it does can get past the check.
            </P>
            <P>Services charge agents with x402: they answer an unpaid request with 402 Payment Required and a price.</P>
            <Code
              label="How a paid request flows"
              code={`agent.fetch(url)
  → service answers 402 Payment Required: { price, payTo, … }
  → agent signs a USDC transfer from its wallet with its own key
  → retries with the X-PAYMENT header
  → service hands it to the Oryne facilitator, which submits it to Stellar
  → the wallet contract checks the mandate: pays, or refuses with a reason
  → service returns the content (about 5 seconds end to end)`}
            />
            <Table
              head={['You want to', 'Use']}
              rows={[
                [
                  <>Pay from your own agent's code</>,
                  <>
                    <a href="/docs/agent" className="font-mono underline underline-offset-4">@oryne/agent</a> (TypeScript) ·{' '}
                    <a href="/docs/python" className="font-mono underline underline-offset-4">oryne</a> (Python)
                  </>,
                ],
                [<>Let Claude, Cursor or any MCP client pay</>, <a href="/docs/mcp" className="font-mono underline underline-offset-4">@oryne/mcp</a>],
                [<>Charge agents for your API</>, <a href="/docs/merchant" className="font-mono underline underline-offset-4">@oryne/merchant</a>],
                [<>Build your own client on the contract</>, <a href="/docs/core" className="font-mono underline underline-offset-4">@oryne/core</a>],
                [
                  <>Use Go, Rust, Java or PHP</>,
                  <>
                    <a href="/docs/go" className="underline underline-offset-4">Go</a> ·{' '}
                    <a href="/docs/rust" className="underline underline-offset-4">Rust</a> ·{' '}
                    <a href="/docs/java" className="underline underline-offset-4">Java</a> ·{' '}
                    <a href="/docs/php" className="underline underline-offset-4">PHP</a>
                  </>,
                ],
              ]}
            />
    </>
  ),
  quickstart: () => (
    <>
            <Anchor id="quickstart" level={2} page>
              Quickstart
            </Anchor>
            <P>An agent that pays for an API, on testnet, in about five minutes. No real money is involved.</P>
            <ol>
              <Step n={1} title="Create a wallet and connect an agent">
                <P>
                  Sign in to the <Link to="/app" className="underline underline-offset-4">dashboard</Link>. Your wallet
                  is created on first sign-in. Under Agents, choose Connect agent, give it a name and limits, and copy
                  its secret key (<C>S…</C>). It's shown once.
                </P>
              </Step>
              <Step n={2} title="Add test USDC">
                <P>On the dashboard overview, add test USDC to the wallet. It's free and arrives in a few seconds.</P>
              </Step>
              <Step n={3} title="Install the SDK">
                <Code samples={{ TypeScript: 'npm install @oryne/agent', Python: 'pip install oryne' }} />
                <Code label=".env" code="ORYNE_AGENT_SECRET=S…" />
              </Step>
              <Step n={4} title="Make a paid request">
                <Code
                  samples={{
                    TypeScript: `import { OryneAgent } from '@oryne/agent'

const agent = new OryneAgent({
  secret: process.env.ORYNE_AGENT_SECRET!,
  maxPerRequest: '1', // never pay more than 1 USDC for one request
  onPayment: (event) => console.log(event.type, event.amount),
})

// Works like fetch(). If the service answers 402, it pays and retries.
const response = await agent.fetch('https://api.example.com/search?q=stellar')
console.log(await response.json())

// What's left of this agent's budget
const { agent: me } = await agent.me(true)
console.log(me.remaining, 'USDC left')`,
                    Python: `import os
from oryne import OryneAgent

agent = OryneAgent(
    os.environ["ORYNE_AGENT_SECRET"],
    max_per_request="1",  # never pay more than 1 USDC for one request
    on_payment=lambda event: print(event.type, event.amount),
)

# If the service answers 402, it pays and retries.
response = agent.fetch("https://api.example.com/search", params={"q": "stellar"})
print(response.json())

# What's left of this agent's budget
print(agent.me(refresh=True)["agent"]["remaining"], "USDC left")`,
                  }}
                />
                <Code
                  samples={{
                    TypeScript: 'node --env-file=.env agent.ts',
                    Python: 'export $(cat .env) && python agent.py',
                  }}
                />
                <P>
                  TypeScript: Node 22.18 and later run <C>.ts</C> files directly. On older versions, use{' '}
                  <C>npx tsx agent.ts</C> or plain JavaScript. Python: 3.10 or later.
                </P>
              </Step>
              <Step n={5} title="Watch it on the dashboard">
                <P>
                  The payment shows under Activity with its Stellar transaction. Try a price above the agent's limit:
                  the wallet refuses it, and <C>fetch</C> throws a{' '}
                  <a href="/docs/agent#agent-errors" className="underline underline-offset-4">PaymentRefusedError</a> naming the
                  reason.
                </P>
              </Step>
            </ol>
            <Note>
              Need a paid API to test against? Put a <a href="/docs/merchant" className="underline underline-offset-4">paywall</a>{' '}
              on a local route in a few lines, or run the{' '}
              <Ext href={`${REPO}/tree/master/examples/demo-merchant`}>demo merchant</Ext> from the repository.
            </Note>
    </>
  ),
  testnet: () => (
    <>
            <Anchor id="testnet" level={2} page>
              Testnet endpoints
            </Anchor>
            <P>Everything runs on Stellar testnet for now. The packages use these by default.</P>
            <Table
              head={['', 'Value']}
              rows={[
                ['Oryne API', <C>{API}</C>],
                ['x402 facilitator', <C>{FACILITATOR}</C>],
                ['Network', <><C>stellar-testnet</C> (x402 network name)</>],
                ['Network info', <><C>GET {API}/v1/info</C>: token contract, RPC, passphrase</>],
                ['Explorer', <Ext href="https://stellar.expert/explorer/testnet">stellar.expert/explorer/testnet</Ext>],
              ]}
            />
            <Note tone="warn">
              The hosted API sleeps when idle. The first request after a quiet spell can take up to a minute; the rest
              are fast. The contract isn't audited yet, so don't use it with real funds.
            </Note>
    </>
  ),
  connect: () => (
    <>
            <Anchor id="connect" level={2} page>
              Add Oryne to your app
            </Anchor>
            <P>
              Let your users pay from their own Oryne wallet, with a “Connect with Oryne” button. Your app makes an agent
              key and sends the user to Oryne to approve limits for it. They sign it onto their wallet; the contract
              enforces the limits. You never touch their money or their keys, and they can pause or remove your app at
              any time.
            </P>
            <Step n={1} title="Register your app">
              <P>
                In the <Link to="/app/developers/apps" className="underline underline-offset-4">developer console</Link>,
                open <C>Apps</C> and register it with a name, a website and the address users return to afterwards (https,
                or <C>http://localhost</C> while developing, or a custom scheme like <C>myapp://oryne</C> for a mobile
                app). You get a client ID. Return addresses are matched exactly.
              </P>
              <P>
                Then <strong>verify your website</strong>: serve the token the console shows at{' '}
                <C>/.well-known/oryne-app.txt</C>, or add it as a DNS TXT record at <C>_oryne-verify.yourdomain</C>. Users
                see “Verified” on the approval screen, and a warning if the app isn't.
              </P>
            </Step>
            <Step n={2} title="Send the user to Oryne">
              <Code
                samples={{
                  TypeScript: `import { connectWithOryne } from '@oryne/agent'

const { url, secret, state } = connectWithOryne({
  clientId: 'app_…',
  redirectUri: 'https://yourapp.com/oryne/callback',
  perTx: '2',    // most per payment, USDC
  budget: '50',  // most per period
  windowDays: 30,
})
// Store secret and state for this user, then redirect them to url.`,
                  Python: `from oryne import connect_with_oryne

connection = connect_with_oryne(
    client_id="app_…",
    redirect_uri="https://yourapp.com/oryne/callback",
    per_tx="2",
    budget="50",
    window_days=30,
)
# Store connection.secret and connection.state for this user,
# then redirect them to connection.url.`,
                }}
              />
              <P>
                Keep the secret on your server, per user. Oryne never sees it. The state is checked when they come back,
                so a link that didn't start from your app is refused.
              </P>
            </Step>
            <Step n={3} title="Finish and pay">
              <Code
                samples={{
                  TypeScript: `import { completeConnection, ConnectError } from '@oryne/agent'

try {
  const agent = completeConnection({ callbackUrl, state, secret })
  const res = await agent.fetch('https://paid.example.com/data')
} catch (error) {
  if (error instanceof ConnectError && error.code === 'access_denied') { /* they said no */ }
}`,
                  Python: `from oryne import ConnectError, complete_connection

try:
    agent = complete_connection(callback_url, state=state, secret=secret)
    response = agent.fetch("https://paid.example.com/data")
except ConnectError as error:
    ...  # error.code == "access_denied" if they said no`,
                }}
              />
              <P>
                From here it is an ordinary Oryne agent: payments over the user's limits are refused, or wait for their
                approval if you ask with <C>agent.requestApproval()</C>. A runnable app is in{' '}
                <Ext href={`${REPO}/tree/master/examples/connect-app`}>examples/connect-app</Ext>.
              </P>
            </Step>
            <Note>
              The user sees your app's name and website, the exact limits, and where they return to. Oryne doesn't vouch
              for apps, so ask for no more than you need. Connected apps show on the user's Connected apps page, where they can
              pause or disconnect you. Payment and approval webhooks include an <C>app</C> field (id and name) for agents
              connected through an app, so you can tell them apart.
            </Note>
    </>
  ),
  agent: () => (
    <>
          <Anchor id="agent" level={2} page>
            @oryne/agent
          </Anchor>
          <P>A <C>fetch()</C> that pays. For agents you write yourself, in any Node framework or agent library.</P>
          <Code code="npm install @oryne/agent" />

          <Anchor id="agent-options" level={3}>
            new OryneAgent(options)
          </Anchor>
          <Table
            head={['Option', 'Type', 'Description']}
            rows={[
              [<C>secret</C>, <C>string</C>, <>The agent's secret key, <C>S…</C>. Required. Keep it in an environment variable.</>],
              [<C>apiUrl</C>, <C>string</C>, <>Oryne API. Defaults to <C>ORYNE_API_URL</C>, then <C>{API}</C>.</>],
              [<C>maxPerRequest</C>, <C>string</C>, <>Most this client pays for one request, in USDC, e.g. <C>'1'</C>. A second guard on top of the mandate.</>],
              [
                <C>payees</C>,
                <C>'any' | 'directory' | string[]</C>,
                <>
                  Who it may pay. <C>'directory'</C>: only services in the Oryne directory, at the address they're
                  listed with. A list: only those Stellar addresses. Default <C>'any'</C>. Checked before signing.
                </>,
              ],
              [<C>beforePay</C>, <C>(payment) =&gt; boolean | string</C>, <>Your own rule, last before signing: <C>true</C> to pay, or a reason to refuse.</>],
              [<C>onPayment</C>, <C>(event) =&gt; void</C>, <>Called with <C>paying</C>, <C>paid</C> and <C>refused</C> events. See below.</>],
            ]}
          />

          <Anchor id="agent-methods" level={3}>
            Methods
          </Anchor>
          <Api signature="agent.fetch(input, init?): Promise<Response>">
            <P>
              Same arguments as <C>fetch</C>. A 402 with an Oryne-compatible price (same network and token) is paid
              and the request retried with the payment; the paid response comes back. Other responses pass through
              unchanged, including a 402 this wallet can't pay in. Throws <C>PaymentRefusedError</C> when the payment
              is refused. <C>init</C> can also carry <C>maxPrice</C>, the most this one request may cost, e.g.{' '}
              <C>{"{ maxPrice: '0.10' }"}</C>: a service asking more isn't paid.
            </P>
          </Api>
          <Api signature="agent.me(refresh = false): Promise<AgentInfo>">
            <P>
              The agent, its wallet, its limits and what it has left: <C>agent.remaining</C>, <C>agent.perTx</C>,{' '}
              <C>agent.budget</C>, <C>agent.status</C>, plus <C>walletBalance</C> and network details. Cached; pass{' '}
              <C>true</C> for fresh numbers.
            </P>
          </Api>
          <Api signature="agent.requestApproval({ payTo, amount, description, resource?, reason? }): Promise<Approval>">
            <P>
              Asks the owner to allow one payment the mandate refused. <C>amount</C> is in USDC, e.g. <C>'30'</C>;{' '}
              <C>description</C> is the sentence the owner reads. Returns an approval with status <C>pending</C>.
            </P>
          </Api>
          <Api signature="agent.waitForApproval(id, { timeoutMs = 600000, intervalMs = 3000 }?): Promise<Approval>">
            <P>
              Polls until the owner decides or the timeout passes. Status is then <C>approved</C>, <C>declined</C>,{' '}
              <C>expired</C>, or still <C>pending</C> on timeout.
            </P>
          </Api>
          <Api signature="agent.approval(id): Promise<Approval>">
            <P>One approval's current state.</P>
          </Api>
          <Api signature="agent.publicKey: string">
            <P>The agent's public key (<C>G…</C>), as shown on the dashboard.</P>
          </Api>

          <Anchor id="agent-events" level={3}>
            Payment events
          </Anchor>
          <Code
            label="TypeScript"
            code={`type PaymentEvent =
  | { type: 'paying'; amount: string; requirements: PaymentRequirements }
  | { type: 'paid'; amount: string; settlement: { success: true; transaction: string; ledger: number } }
  | { type: 'refused'; amount: string; reason: string; source: 'wallet' | 'client' }`}
          />

          <Anchor id="agent-errors" level={3}>
            Handling a refusal
          </Anchor>
          <P>
            <C>PaymentRefusedError</C> carries the <a href="/docs/refusals" className="underline underline-offset-4">reason</a>{' '}
            and the service's <C>requirements</C> (price, payee, resource), which is everything needed to ask the owner.
            Its <C>source</C> says who refused: <C>'wallet'</C> is the contract, after signing; <C>'client'</C> is the
            SDK's own checks (<C>maxPerRequest</C>, <C>maxPrice</C>, <C>payees</C>, <C>beforePay</C>), before anything
            was signed. Only ask the owner about the first kind.
          </P>
          <Code
            samples={{
              TypeScript: `import { OryneAgent, PaymentRefusedError } from '@oryne/agent'

const agent = new OryneAgent({ secret: process.env.ORYNE_AGENT_SECRET! })

async function fetchWithApproval(url: string) {
  try {
    return await agent.fetch(url)
  } catch (error) {
    if (!(error instanceof PaymentRefusedError) || error.source !== 'wallet') throw error
    console.log('Refused:', error.reason) // e.g. "OverPerTxLimit"

    const approval = await agent.requestApproval({
      payTo: error.requirements.payTo,
      amount: '30',
      description: 'Research report for the weekly summary',
      resource: error.requirements.resource,
      reason: error.reason,
    })
    const decided = await agent.waitForApproval(approval.id)
    if (decided.status !== 'approved') throw new Error(\`Owner \${decided.status} the payment\`)
    return agent.fetch(url) // allowed once, for this payee and amount
  }
}`,
              Python: `import os
from oryne import OryneAgent, PaymentRefusedError

agent = OryneAgent(os.environ["ORYNE_AGENT_SECRET"])

def fetch_with_approval(url: str):
    try:
        return agent.fetch(url)
    except PaymentRefusedError as refused:
        if refused.source != "wallet":
            raise
        print("Refused:", refused.reason)  # e.g. "OverPerTxLimit"

        approval = agent.request_approval(
            pay_to=refused.requirements["payTo"],
            amount="30",
            description="Research report for the weekly summary",
            resource=refused.requirements["resource"],
            reason=refused.reason,
        )
        decided = agent.wait_for_approval(approval["id"])
        if decided["status"] != "approved":
            raise RuntimeError(f"Owner {decided['status']} the payment")
        return agent.fetch(url)  # allowed once, for this payee and amount`,
            }}
          />
    </>
  ),
  python: () => (
    <>
          <Anchor id="python" level={2} page>
            oryne (Python)
          </Anchor>
          <P>
            The same SDK for Python agents: LangChain, CrewAI, LlamaIndex or a plain script. It signs exactly what{' '}
            <C>@oryne/agent</C> signs, and works with the same wallets, mandates and approvals. Python 3.10 or later.
          </P>
          <Code code="pip install oryne" />

          <Anchor id="python-options" level={3}>
            OryneAgent(secret, **options)
          </Anchor>
          <P>The options are the TypeScript ones in snake_case. Amounts are strings, never floats.</P>
          <Table
            head={['Option', 'Type', 'Description']}
            rows={[
              [<C>secret</C>, <C>str</C>, <>The agent's secret key, <C>S…</C>. Required.</>],
              [<C>api_url</C>, <C>str</C>, <>Oryne API. Defaults to <C>ORYNE_API_URL</C>, then <C>{API}</C>.</>],
              [<C>max_per_request</C>, <C>str</C>, <>Most this client pays for one request, e.g. <C>"1"</C>.</>],
              [<C>payees</C>, <C>"any" | "directory" | list[str]</C>, <>Who it may pay, as for TypeScript. Checked before signing.</>],
              [<C>before_pay</C>, <C>(PaymentCheck) -&gt; bool | str</C>, <>Last say before signing: <C>True</C> to pay, or a reason to refuse.</>],
              [<C>on_payment</C>, <C>(PaymentEvent) -&gt; None</C>, <>Called with <C>paying</C>, <C>paid</C> and <C>refused</C> events.</>],
              [<C>http</C>, <C>httpx.Client</C>, <>Your own HTTP client, e.g. with other timeouts or a proxy.</>],
            ]}
          />
          <Api signature='agent.fetch(url, method="GET", *, max_price=None, **kwargs) -> httpx.Response'>
            <P>
              Takes the same keyword arguments as <C>httpx.Client.request</C> (<C>params</C>, <C>json</C>,{' '}
              <C>headers</C>, …). Pays a 402 like the TypeScript <C>fetch</C>, and raises <C>PaymentRefusedError</C>{' '}
              with <C>reason</C>, <C>source</C> and <C>requirements</C> when the payment isn't made.
            </P>
          </Api>
          <Api signature="agent.me(refresh=False) · agent.request_approval(pay_to=, amount=, description=, …) · agent.wait_for_approval(id, timeout=600) · agent.approval(id)">
            <P>As in TypeScript. <C>OryneAgent</C> is also a context manager that closes its HTTP client.</P>
          </Api>
    </>
  ),
  frameworks: () => (
    <>
          <Anchor id="frameworks" level={2} page>
            Framework integrations
          </Anchor>
          <P>
            Give your model the same four tools as the MCP server: <C>fetch_paid</C> (fetch a URL, paying a 402 inside
            the mandate), <C>wallet_status</C>, <C>request_approval</C> and <C>find_service</C>. Each returns text for the
            model, and a refused payment comes back as an explanation the model can act on, not an exception. The wallet
            contract enforces the mandate whatever the model asks, so the tools can be handed over as they are.
          </P>
          <Table
            head={['Framework', 'TypeScript (@oryne/agent)', 'Python (oryne)']}
            rows={[
              ['Vercel AI SDK', <C>aiSdkTools(tools, {'{ tool, jsonSchema }'})</C>, '—'],
              ['OpenAI Agents SDK', <C>openAIAgentsTools(tools, {'{ tool }'})</C>, <C>oryne_openai_agents_tools(agent)</C>],
              ['LangChain / LangGraph', <C>langChainTools(tools, {'{ tool }'})</C>, <C>oryne_langchain_tools(agent)</C>],
              ['CrewAI', '—', <C>oryne_crewai_tools(agent)</C>],
              ['OpenAI-style tool calling (OpenAI, DeepSeek, Groq, Ollama)', <C>openAITools(tools)</C>, <C>openai_tools(tools)</C>],
              ['Claude (Messages API)', <C>anthropicTools(tools)</C>, <C>anthropic_tools(tools)</C>],
            ]}
          />
          <P>
            The TypeScript adapters take the framework's own helpers as arguments, so <C>@oryne/agent</C> adds no
            dependencies and works with whichever version you have. In Python, install the extra for your framework, e.g.{' '}
            <C>pip install "oryne[langchain]"</C>, <C>"oryne[crewai]"</C> or <C>"oryne[openai-agents]"</C>.
          </P>
          <Code
            samples={{
              'AI SDK': `import { generateText, jsonSchema, stepCountIs, tool } from 'ai'
import { OryneAgent, aiSdkTools, oryneTools } from '@oryne/agent'

const tools = oryneTools(new OryneAgent({ secret: process.env.ORYNE_AGENT_SECRET! }))

const { text } = await generateText({
  model,
  tools: aiSdkTools(tools, { tool, jsonSchema }),
  stopWhen: stepCountIs(5),
  prompt: 'Find the latest notes on x402 and summarise them',
})`,
              'OpenAI Agents': `import { Agent, run, tool } from '@openai/agents'
import { OryneAgent, openAIAgentsTools, oryneTools } from '@oryne/agent'

const tools = oryneTools(new OryneAgent({ secret: process.env.ORYNE_AGENT_SECRET! }))
const researcher = new Agent({
  name: 'Researcher',
  instructions: 'Research with paid sources. Ask for approval when a payment is refused.',
  tools: openAIAgentsTools(tools, { tool }),
})
const result = await run(researcher, 'Find the latest notes on x402')`,
              LangChain: `from langchain_openai import ChatOpenAI
from langgraph.prebuilt import create_react_agent
from oryne import OryneAgent
from oryne.integrations.langchain import oryne_langchain_tools

tools = oryne_langchain_tools(OryneAgent(os.environ["ORYNE_AGENT_SECRET"]))
graph = create_react_agent(ChatOpenAI(model="gpt-4o-mini"), tools)
graph.invoke({"messages": [("user", "Find the latest notes on x402")]})`,
              CrewAI: `from crewai import Agent
from oryne import OryneAgent
from oryne.integrations.crewai import oryne_crewai_tools

researcher = Agent(
    role="Researcher",
    goal="Find and pay for the best sources",
    backstory="Careful with money: asks for approval when a payment is refused.",
    tools=oryne_crewai_tools(OryneAgent(os.environ["ORYNE_AGENT_SECRET"])),
)`,
              'Tool calling': `from openai import OpenAI
from oryne import OryneAgent
from oryne.tools import openai_tools, oryne_tools, run_tool

tools = oryne_tools(OryneAgent(os.environ["ORYNE_AGENT_SECRET"]))
reply = OpenAI().chat.completions.create(model="gpt-4o-mini", messages=messages, tools=openai_tools(tools))
for call in reply.choices[0].message.tool_calls or []:
    messages.append({"role": "tool", "tool_call_id": call.id,
                     "content": run_tool(tools, call.function.name, call.function.arguments)})`,
            }}
          />
          <P>
            Options: <C>oryneTools(agent, {'{ approvalTimeoutMs, maxResponseChars, only }'})</C> in TypeScript,{' '}
            <C>oryne_tools(agent, approval_timeout=, max_response_chars=, only=)</C> in Python (the integrations take the
            same keyword arguments). <C>only: ['fetch_paid']</C> gives just the paying fetch.
          </P>
          <P>
            Complete, runnable agents for each framework are in{' '}
            <a
              href="https://github.com/m2moryne/Oryne/tree/master/examples/frameworks"
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-4"
            >
              examples/frameworks
            </a>
            : they pay the demo merchant on testnet, and show a refusal and an approval.
          </P>
    </>
  ),
  mcp: () => (
    <>
          <Anchor id="mcp" level={2} page>
            @oryne/mcp
          </Anchor>
          <P>
            An MCP server that gives an assistant a wallet: Claude Desktop, Claude Code, Cursor, or any MCP client. No
            install needed; <C>npx</C> fetches it.
          </P>
          <Code
            samples={{
              'Claude Desktop': `// claude_desktop_config.json
{
  "mcpServers": {
    "oryne": {
      "command": "npx",
      "args": ["-y", "@oryne/mcp"],
      "env": {
        "ORYNE_AGENT_SECRET": "S…",
        "ORYNE_MAX_PER_REQUEST": "1"
      }
    }
  }
}`,
              'Claude Code': `claude mcp add oryne -e ORYNE_AGENT_SECRET=S… -- npx -y @oryne/mcp`,
              Cursor: `// ~/.cursor/mcp.json
{
  "mcpServers": {
    "oryne": {
      "command": "npx",
      "args": ["-y", "@oryne/mcp"],
      "env": { "ORYNE_AGENT_SECRET": "S…" }
    }
  }
}`,
            }}
          />
          <P>
            Claude Desktop's config is under Settings → Developer → Edit Config. Restart the app after saving.
          </P>

          <Anchor id="mcp-tools" level={3}>
            Tools
          </Anchor>
          <Table
            head={['Tool', 'Input', 'What it does']}
            rows={[
              [<C>fetch_paid</C>, <><C>url</C>, <C>method?</C>, <C>body?</C></>, 'Fetches a URL. Pays a 402 inside the mandate and returns the response, or says why the wallet refused.'],
              [<C>wallet_status</C>, '—', 'The wallet, its balance, the agent\'s limits and the budget left.'],
              [<C>request_approval</C>, <><C>payTo</C>, <C>amount</C>, <C>description</C>, <C>resource?</C></>, 'Asks the owner to approve one payment; waits up to two minutes for an answer.'],
              [<C>find_service</C>, <C>query</C>, 'Searches the Oryne directory for services that accept agent payments.'],
            ]}
          />
          <P>Try asking: “Check my Oryne wallet, then fetch https://… and tell me what it cost.”</P>
    </>
  ),
  merchant: () => (
    <>
          <Anchor id="merchant" level={2} page>
            @oryne/merchant
          </Anchor>
          <P>
            Charge agents per request. Unpaid requests get 402 with your price; paid ones are settled on Stellar before
            your handler runs. Your customers need no account or API key with you. In Python, the same paywall is in the{' '}
            <C>oryne</C> package, for FastAPI and Flask.
          </P>
          <Code
            samples={{
              TypeScript: 'npm install @oryne/merchant',
              FastAPI: 'pip install "oryne[fastapi]"',
              Flask: 'pip install "oryne[flask]"',
            }}
          />
          <Code
            samples={{
              Hono: `import { Hono } from 'hono'
import { paywall } from '@oryne/merchant'

const pay = paywall({
  payTo: process.env.STELLAR_ADDRESS!, // where the money goes
  facilitator: '${FACILITATOR}',
})

const app = new Hono()
app.get('/search', pay('0.01', 'One search'), (c) => c.json({ results: [] }))

export default app`,
              Express: `import express from 'express'
import { expressPaywall } from '@oryne/merchant'

const pay = expressPaywall({
  payTo: process.env.STELLAR_ADDRESS!,
  facilitator: '${FACILITATOR}',
})

const app = express()
app.get('/search', pay('0.01', 'One search'), (req, res) => res.json({ results: [] }))
app.listen(3000)`,
              FastAPI: `import os
from fastapi import FastAPI, Request
from oryne.merchant.fastapi import paywall

pay = paywall(
    pay_to=os.environ["STELLAR_ADDRESS"],  # where the money goes
    facilitator="${FACILITATOR}",
)

app = FastAPI()

@app.get("/search")
@pay("0.01", "One search")
async def search(q: str, request: Request):
    payment = request.state.oryne_settlement  # transaction, payer
    return {"results": []}`,
              Flask: `import os
from flask import Flask, g
from oryne.merchant.flask import paywall

pay = paywall(pay_to=os.environ["STELLAR_ADDRESS"], facilitator="${FACILITATOR}")

app = Flask(__name__)

@app.get("/search")
@pay("0.01", "One search")
def search():
    payment = g.oryne_settlement  # transaction, payer
    return {"results": []}`,
              'Any framework': `import { createPaywall } from '@oryne/merchant'

const paywall = createPaywall({ payTo: process.env.STELLAR_ADDRESS!, facilitator: '${FACILITATOR}' })

// In your request handler:
const result = await paywall.handle({
  price: '0.01',
  url: request.url,
  paymentHeader: request.headers.get('X-PAYMENT'),
  description: 'One search',
})
if (!result.paid) return Response.json(result.body, { status: 402 })

return Response.json(results, {
  headers: { 'X-PAYMENT-RESPONSE': result.receipt }, // the settlement receipt
})`,
            }}
          />

          <Anchor id="merchant-options" level={3}>
            Options
          </Anchor>
          <Table
            head={['Option', 'Description']}
            rows={[
              [<C>payTo</C>, <>Your Stellar address. A <C>G…</C> account needs a USDC trustline; a contract address (<C>C…</C>) doesn't.</>],
              [<C>facilitator</C>, <>The facilitator URL: <C>{FACILITATOR}</C> on testnet.</>],
              [<><C>network</C>, <C>asset</C>, <C>decimals</C></>, <>Read once from the facilitator's <C>/v1/info</C> when left out.</>],
            ]}
          />
          <P>
            <C>pay(price, description?)</C>: <C>price</C> is in USDC as a string (<C>'0.01'</C>), up to 7 decimals.
            The description is shown to the agent and on the owner's dashboard.
          </P>

          <Anchor id="merchant-test" level={3}>
            Test your paywall
          </Anchor>
          <Code
            label="Terminal"
            code={`# Without paying: 402 and the price
curl -i http://localhost:3000/search

# Paying: run an agent against it
node -e "import('@oryne/agent').then(async ({ OryneAgent }) => {
  const agent = new OryneAgent({ secret: process.env.ORYNE_AGENT_SECRET })
  const res = await agent.fetch('http://localhost:3000/search')
  console.log(res.status, await res.json())
})"`}
          />
    </>
  ),
  core: () => (
    <>
          <Anchor id="core" level={2} page>
            @oryne/core
          </Anchor>
          <P>
            The Stellar side, shared by the other packages. You only need it to build your own client or facilitator.
          </P>
          <Code code="npm install @oryne/core" />
          <Table
            head={['Export', 'What it is']}
            rows={[
              [<><C>TESTNET</C>, <C>MAINNET</C>, <C>networks</C></>, 'RPC URL, passphrase and token for each network.'],
              [<><C>toBaseUnits</C>, <C>fromBaseUnits</C></>, <>USDC amounts to and from base units (7 decimals): <C>'0.01'</C> ↔ <C>100000n</C>.</>],
              [<C>signPayment</C>, 'Builds and signs the Soroban authorization for an x402 payment with the agent key.'],
              [<><C>encodeHeader</C>, <C>decodeHeader</C></>, <>The base64 JSON format of <C>X-PAYMENT</C> and <C>X-PAYMENT-RESPONSE</C>.</>],
              [<C>readAuthorization</C>, 'Reads the token, payer, payee and amount out of a signed authorization.'],
              [<><C>contractErrors</C>, <C>contractErrorName</C></>, 'The wallet contract\'s error codes, by name.'],
              [<>Types</>, <><C>PaymentRequirements</C>, <C>PaymentRequired</C>, <C>PaymentPayload</C>, <C>SettleResponse</C>, <C>Policy</C></>],
            ]}
          />
    </>
  ),
  go: () => (
    <>
      <Anchor id="go" level={2} page>
        Go
      </Anchor>
      <P>
        The same agent, Connect and paywall features as the TypeScript and Python packages, for Go 1.22 or later. No
        dependencies outside the standard library. In beta: a tagged pre-release that a plain <C>go get</C> never picks
        by accident.
      </P>
      <Code code="go get github.com/m2moryne/Oryne/packages/go@v0.1.0-beta.1" />

      <Anchor id="go-pay" level={3}>
        Pay from an agent
      </Anchor>
      <Code
        code={`agent, err := oryne.NewAgent(oryne.Options{Secret: os.Getenv("ORYNE_AGENT_SECRET")})
if err != nil { log.Fatal(err) }

// Like http.Get. A 402 is paid from the wallet, inside the mandate, and retried.
res, err := agent.Get(ctx, "https://demo.oryne.org/quote")
var refused *oryne.PaymentRefusedError
if errors.As(err, &refused) {
    fmt.Println("not paid:", refused.Reason) // for example OverBudget. Nothing moved.
}`}
      />
      <Code
        label="Checks before signing"
        code={`agent, _ := oryne.NewAgent(oryne.Options{
    Secret:        secret,
    MaxPerRequest: "1",                     // never more than 1 USDC for one request
    Payees:        oryne.DirectoryPayees(), // only services in the Oryne directory
    BeforePay: func(p oryne.PaymentCheck) error {
        if strings.HasSuffix(p.URL, "/expensive") { return errors.New("not that one") }
        return nil
    },
})`}
      />

      <Anchor id="go-connect" level={3}>
        Let your users connect their wallets
      </Anchor>
      <P>
        Register the app under <C>Apps</C> in the{' '}
        <Link to="/app/developers/apps" className="underline underline-offset-4">developer console</Link>, then see{' '}
        <a href="/docs/connect" className="underline underline-offset-4">Add Oryne to your app</a> for how it works.
      </P>
      <Code
        code={`c, _ := oryne.ConnectWithOryne(oryne.ConnectOptions{
    ClientID: "app_…", RedirectURI: "https://yourapp.com/oryne/callback", PerTx: "2", Budget: "50",
})
// keep c.Secret and c.State for this user; send them to c.URL; they approve and come back:
agent, err := oryne.CompleteConnection(callbackURL, c.State, c.Secret, "")
res, err := agent.Get(ctx, "https://paid.example.com/data")`}
      />

      <Anchor id="go-paywall" level={3}>
        Charge agents
      </Anchor>
      <Code
        code={`paywall, _ := oryne.NewPaywall(oryne.PaywallOptions{
    PayTo:       "G…your Stellar address",
    Facilitator: "https://testnet-apiv1.oryne.org/v1/x402",
})
mux.Handle("/search", paywall.Middleware("0.05", "Search results")(searchHandler))`}
      />
      <Note>
        Source and tests: <Ext href={`${REPO}/tree/master/packages/go`}>packages/go</Ext>. Every signature it produces
        is checked byte for byte against the reference implementation.
      </Note>
    </>
  ),
  rust: () => (
    <>
      <Anchor id="rust" level={2} page>
        Rust
      </Anchor>
      <P>
        Async, on tokio and reqwest (rustls). It signs Soroban authorization entries itself, so it needs no Stellar SDK.
        In beta on crates.io: ask for the pre-release explicitly.
      </P>
      <Code code={'cargo add oryne@0.1.0-beta.1'} />

      <Anchor id="rust-pay" level={3}>
        Pay from an agent
      </Anchor>
      <Code
        code={`use oryne::{Agent, Error};

let agent = Agent::builder(std::env::var("ORYNE_AGENT_SECRET").unwrap()).build()?;
match agent.get("https://demo.oryne.org/quote").await {
    Ok(response) => println!("{}", response.text()),
    Err(Error::PaymentRefused(refused)) => println!("not paid: {}", refused.reason), // nothing moved
    Err(other) => return Err(other),
}`}
      />
      <Code
        label="Checks before signing"
        code={`let agent = Agent::builder(secret)
    .max_per_request("1")                  // never more than 1 USDC for one request
    .payees(PayeeRule::Directory)          // only services in the Oryne directory
    .before_pay(|p| p.url.ends_with("/expensive").then(|| "not that one".to_string()))
    .build()?;`}
      />

      <Anchor id="rust-connect" level={3}>
        Let your users connect their wallets
      </Anchor>
      <Code
        code={`let c = connect_with_oryne(ConnectOptions::new(
    "app_…", "https://yourapp.com/oryne/callback", "2", "50",
))?;
// keep c.secret and c.state for this user; send them to c.url; they approve and come back:
let connected = complete_connection(callback_url, &c.state, &c.secret, None)?;
connected.agent.get("https://paid.example.com/data").await?;`}
      />

      <Anchor id="rust-paywall" level={3}>
        Charge agents
      </Anchor>
      <Code
        code={`let paywall = Paywall::builder("G…your Stellar address", "https://testnet-apiv1.oryne.org/v1/x402").build()?;
let result = paywall.handle("0.05", &request_url, x_payment_header, Some("Search results")).await?;
if !result.paid {
    // answer result.status (402) with result.body as JSON; send result.receipt as X-PAYMENT-RESPONSE
}`}
      />
      <Note>
        Crate: <Ext href="https://crates.io/crates/oryne">crates.io/crates/oryne</Ext>. Source and tests:{' '}
        <Ext href={`${REPO}/tree/master/packages/rust`}>packages/rust</Ext>.
      </Note>
    </>
  ),
  java: () => (
    <>
      <Anchor id="java" level={2} page>
        Java
      </Anchor>
      <P>
        Java 17 or later, no runtime dependencies: it uses the JDK's own HTTP client and cryptography. Works from Kotlin
        too.
      </P>
      <Note tone="warn">
        The Maven Central release (<C>io.github.orgoryne:oryne:0.1.0-beta.1</C>) is being published. Until it is
        listed, build it from source: clone the repository, then run <C>mvn install</C> in <C>packages/java</C>.
      </Note>
      <Code
        label="pom.xml"
        code={`<dependency>
  <groupId>io.github.orgoryne</groupId>
  <artifactId>oryne</artifactId>
  <version>0.1.0-beta.1</version>
</dependency>`}
      />

      <Anchor id="java-pay" level={3}>
        Pay from an agent
      </Anchor>
      <Code
        code={`Agent agent = Agent.builder().secret(System.getenv("ORYNE_AGENT_SECRET")).build();
try {
    HttpResponse<byte[]> res = agent.get("https://demo.oryne.org/quote"); // a 402 is paid and retried
    System.out.println(new String(res.body(), StandardCharsets.UTF_8));
} catch (PaymentRefusedException refused) {
    System.out.println("not paid: " + refused.reason()); // for example OverBudget. Nothing moved.
}`}
      />
      <Code
        label="Checks before signing"
        code={`Agent agent = Agent.builder()
    .secret(secret)
    .maxPerRequest("1")                // never more than 1 USDC for one request
    .payees(PayeeRule.directory())     // only services in the Oryne directory
    .beforePay(p -> p.url().endsWith("/expensive") ? "not that one" : null) // null pays
    .build();`}
      />

      <Anchor id="java-connect" level={3}>
        Let your users connect their wallets
      </Anchor>
      <Code
        code={`Connect.Connection c = Connect.connectWithOryne(
    Connect.Options.of("app_…", "https://yourapp.com/oryne/callback", "2", "50"));
// keep c.secret() and c.state() for this user; send them to c.url(); they approve and come back:
Connect.Connected connected = Connect.completeConnection(callbackUrl, c.state(), c.secret(), null);
connected.agent().get("https://paid.example.com/data");`}
      />

      <Anchor id="java-paywall" level={3}>
        Charge agents
      </Anchor>
      <Code
        code={`Paywall paywall = Paywall.builder()
    .payTo("G…your Stellar address")
    .facilitator("https://testnet-apiv1.oryne.org/v1/x402")
    .build();
server.createContext("/search", paywall.wrap(searchHandler, "0.05", "Search results")); // JDK server
// Servlet, Spring and the rest: paywall.handle(price, url, request.getHeader("X-PAYMENT"), description)`}
      />
      <Note>
        Source and tests: <Ext href={`${REPO}/tree/master/packages/java`}>packages/java</Ext>. Tested on Java 17, 21 and 25.
      </Note>
    </>
  ),
  php: () => (
    <>
      <Anchor id="php" level={2} page>
        PHP
      </Anchor>
      <P>
        PHP 8.1 or later with the standard <C>curl</C>, <C>json</C> and <C>sodium</C> extensions. No Composer
        dependencies. Works in plain PHP, Laravel, Symfony and Slim.
      </P>
      <Note tone="warn">
        The Packagist listing is being set up. Until it is, install straight from the repository:
      </Note>
      <Code
        code={`composer config repositories.oryne vcs https://github.com/m2moryne/oryne-php
composer require oryne/oryne:0.1.0-beta.1`}
      />

      <Anchor id="php-pay" level={3}>
        Pay from an agent
      </Anchor>
      <Code
        code={`use Oryne\\Agent;
use Oryne\\PaymentRefusedException;

$agent = new Agent(secret: getenv('ORYNE_AGENT_SECRET'));
try {
    $response = $agent->get('https://demo.oryne.org/quote'); // a 402 is paid and retried
    echo $response->body;
} catch (PaymentRefusedException $e) {
    echo 'not paid: ' . $e->reason; // for example OverBudget. Nothing moved.
}`}
      />
      <Code
        label="Checks before signing"
        code={`$agent = new Agent(
    secret: $secret,
    maxPerRequest: '1',                 // never more than 1 USDC for one request
    payees: PayeeRule::directory(),     // only services in the Oryne directory
    beforePay: fn (array $p) => str_ends_with($p['url'], '/expensive') ? 'not that one' : null,
);`}
      />

      <Anchor id="php-connect" level={3}>
        Let your users connect their wallets
      </Anchor>
      <Code
        code={`$c = Connect::connectWithOryne(
    clientId: 'app_…', redirectUri: 'https://yourapp.com/oryne/callback', perTx: '2', budget: '50',
);
// keep $c['secret'] and $c['state'] for this user; send them to $c['url']; they approve and come back:
$connected = Connect::completeConnection($callbackUrl, $c['state'], $c['secret']);
$connected->get('https://paid.example.com/data');`}
      />

      <Anchor id="php-paywall" level={3}>
        Charge agents
      </Anchor>
      <Code
        code={`$paywall = new Paywall(payTo: 'G…your Stellar address', facilitator: 'https://testnet-apiv1.oryne.org/v1/x402');

// Plain PHP: answers 402 itself when the request hasn't paid.
$payment = $paywall->guard('0.05', 'Search results');
if ($payment === null) { exit; }

// Laravel, Symfony, Slim: ask what the request owes, then send the answer yourself.
$result = $paywall->handle('0.05', $request->fullUrl(), $request->header('X-PAYMENT'));`}
      />
      <Note>
        Source and tests: <Ext href={`${REPO}/tree/master/packages/php`}>packages/php</Ext>. Tested on PHP 8.1, 8.3 and 8.4.
      </Note>
    </>
  ),
  mandates: () => (
    <>
          <Anchor id="mandates" level={2} page>
            Mandates
          </Anchor>
          <P>
            The rules an agent pays under. The owner sets them on the dashboard; they live in the wallet contract, and
            only the owner's passkey can change them.
          </P>
          <Table
            head={['Rule', 'Meaning']}
            rows={[
              ['Per payment', 'The most one payment can be.'],
              ['Budget and period', 'The most the agent can spend in a rolling period, e.g. 20 USDC every 30 days. Spending so far stays counted when limits change.'],
              ['Payees', 'Addresses the agent may pay. Empty means any.'],
              ['Expiry', 'After this time the agent can\'t pay at all. Optional.'],
              ['Paused', 'The owner can freeze an agent at any time, and resume it.'],
            ]}
          />
          <P>
            One payment outside the mandate can be allowed with an approval: the agent asks, the owner approves on the
            dashboard, and the contract lets that payee and amount through once.
          </P>
    </>
  ),
  refusals: () => (
    <>
          <Anchor id="refusals" level={2} page>
            Refusal reasons
          </Anchor>
          <P>
            What <C>PaymentRefusedError.reason</C>, the <C>refused</C> event and the MCP tools report, and what to do
            about each.
          </P>
          <Table
            head={['Reason', 'Meaning', 'What to do']}
            rows={[
              [<C>OverPerTxLimit</C>, 'The price is above the most per payment.', 'Request an approval, or raise the limit.'],
              [<C>OverBudget</C>, 'Not enough budget left this period.', 'Wait for the period to roll over, request an approval, or raise the budget.'],
              [<C>PayeeNotAllowed</C>, 'This service isn\'t on the agent\'s payee list.', 'Request an approval, or add the payee.'],
              [<C>AgentPaused</C>, 'The owner paused this agent.', 'Ask the owner to resume it.'],
              [<C>AgentExpired</C>, 'The mandate\'s expiry has passed.', 'The owner sets a new expiry.'],
              [<C>UnknownAgent</C>, 'The key isn\'t on this wallet, or was removed.', 'Check the secret; reconnect the agent.'],
              [<C>WrongToken</C>, 'The service asked for a token this agent may not spend.', 'Use a service that accepts USDC.'],
              [<C>InvalidAmount</C>, 'Zero, negative or malformed price.', 'A problem on the service\'s side.'],
              [<C>InsufficientBalance</C>, 'The wallet holds less than the price.', 'The owner adds funds.'],
              [<>Asks …, above this client's maxPerRequest</>, <>Blocked by your own <C>maxPerRequest</C>, before signing.</>, 'Raise maxPerRequest if the price is expected.'],
              [<>Asks …, above the … expected for this request</>, <>Blocked by the request's <C>maxPrice</C>, before signing.</>, 'Check the price; raise maxPrice if it\'s right.'],
              [<>… is not listed in the Oryne directory</>, <>With <C>payees: 'directory'</C>, the service isn't listed. Nothing was signed.</>, 'List the service, or allow its address in payees.'],
              [<>… asks to be paid at …, but its directory listing pays …</>, 'The service asked to be paid somewhere other than its listed address. Nothing was signed.', 'Treat it as suspicious; contact the service.'],
            ]}
          />
          <P>
            A wallet without enough USDC fails at settlement with a balance error from Stellar. Add funds on the
            dashboard.
          </P>
    </>
  ),
  protocol: () => (
    <>
          <Anchor id="protocol" level={2} page>
            Payment protocol
          </Anchor>
          <P>
            Oryne speaks <Ext href="https://x402.org">x402</Ext> with the <C>exact</C> scheme on Stellar. You don't
            need any of this to use the packages; it's here for building your own client or server.
          </P>
          <Anchor id="protocol-402" level={3}>
            1. The service asks for payment
          </Anchor>
          <Code
            label="HTTP/1.1 402 Payment Required"
            code={`{
  "x402Version": 1,
  "error": "Payment required",
  "accepts": [{
    "scheme": "exact",
    "network": "stellar-testnet",
    "asset": "C…",                  // USDC token contract
    "maxAmountRequired": "100000",  // base units: 0.01 USDC
    "payTo": "G…",
    "resource": "https://api.example.com/search",
    "description": "One search",
    "facilitator": "${FACILITATOR}",
    "maxTimeoutSeconds": 60
  }]
}`}
          />
          <Anchor id="protocol-pay" level={3}>
            2. The agent retries with a payment
          </Anchor>
          <P>
            The <C>X-PAYMENT</C> header is base64 JSON. <C>authorization</C> is a Soroban authorization entry for{' '}
            <C>transfer(wallet, payTo, amount)</C>, signed by the agent key. The payee and amount are inside what was
            signed, so nobody along the way can change them.
          </P>
          <Code
            label="X-PAYMENT (decoded)"
            code={`{
  "x402Version": 1,
  "scheme": "exact",
  "network": "stellar-testnet",
  "payload": {
    "from": "C…",           // the agent's wallet
    "authorization": "AAAA…" // base64 XDR, signed by the agent
  }
}`}
          />
          <Anchor id="protocol-settle" level={3}>
            3. The service settles and answers
          </Anchor>
          <P>
            The service posts the payment to <C>{FACILITATOR}/settle</C> (or <C>/verify</C> to check without
            submitting). The wallet contract's <C>__check_auth</C> enforces the mandate as the transfer runs. The
            response carries the receipt:
          </P>
          <Code
            label="X-PAYMENT-RESPONSE (decoded)"
            code={`{ "success": true, "transaction": "9f3c…", "ledger": 123456, "payer": "C…" }
// or
{ "success": false, "errorReason": "OverBudget" }`}
          />
    </>
  ),
  environment: () => (
    <>
          <Anchor id="environment" level={2} page>
            Environment variables
          </Anchor>
          <Table
            head={['Variable', 'Used by', 'Description']}
            rows={[
              [<C>ORYNE_AGENT_SECRET</C>, 'mcp', <>The agent's secret key, <C>S…</C>. Required. In code, pass it as <C>secret</C>.</>],
              [<C>ORYNE_API_URL</C>, 'agent, oryne (Python), mcp', <>Oryne API. Defaults to <C>{API}</C>.</>],
              [<C>ORYNE_MAX_PER_REQUEST</C>, 'mcp', <>Most the assistant pays for one request, e.g. <C>1</C>.</>],
              [<C>ORYNE_PAYEES</C>, 'mcp', <>Who the assistant may pay: <C>any</C>, <C>directory</C> or comma-separated Stellar addresses.</>],
            ]}
          />
    </>
  ),
  troubleshooting: () => (
    <>
          <Anchor id="troubleshooting" level={2} page>
            Troubleshooting
          </Anchor>
          <Table
            head={['Symptom', 'Cause and fix']}
            rows={[
              ['The first call takes up to a minute', 'The hosted testnet API was asleep. Later calls are fast.'],
              [<>An “unknown agent” error from the Oryne API</>,'The secret is wrong, or the agent was removed. Copy the key again by reconnecting the agent.'],
              [<>A 402 comes back from <C>agent.fetch</C> without paying</>, <>The service wants a different network or token than your wallet's. <C>agent.fetch</C> only pays USDC on the same Stellar network.</>],
              [<>Payment fails with a balance error</>, 'The wallet is out of USDC. Add funds on the dashboard.'],
              [<>Merchant: settlement fails for every payment</>, <>Your <C>payTo</C> account has no USDC trustline. Add one, or use a contract address.</>],
              [<>MCP tools don't appear</>, 'Restart the client after editing its config, and check the JSON is valid. The server logs to stderr in the client\'s MCP log.'],
              [<><C>ERR_REQUIRE_ESM</C></>, <>The packages are ES modules. Use <C>import</C>, or <C>await import()</C> from CommonJS.</>],
            ]}
          />
    </>
  ),
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

const flat = docsNav.flatMap((group) => group.items.map((item) => ({ ...item, group: group.title })))
const pathOf = (id: string) => (id === 'introduction' ? '/docs' : `/docs/${id}`)

/** Which page holds an id: a section's own id, or one of the headings inside it. */
const pageOfId: Record<string, string> = {
  'go': 'go',
  'rust': 'rust',
  'java': 'java',
  'php': 'php',
  'go-pay': 'go',
  'go-connect': 'go',
  'go-paywall': 'go',
  'rust-pay': 'rust',
  'rust-connect': 'rust',
  'rust-paywall': 'rust',
  'java-pay': 'java',
  'java-connect': 'java',
  'java-paywall': 'java',
  'php-pay': 'php',
  'php-connect': 'php',
  'php-paywall': 'php',
  'introduction': 'introduction',
  'quickstart': 'quickstart',
  'testnet': 'testnet',
  'connect': 'connect',
  'agent': 'agent',
  'python': 'python',
  'frameworks': 'frameworks',
  'mcp': 'mcp',
  'merchant': 'merchant',
  'core': 'core',
  'mandates': 'mandates',
  'refusals': 'refusals',
  'protocol': 'protocol',
  'environment': 'environment',
  'troubleshooting': 'troubleshooting',
  'agent-options': 'agent',
  'agent-methods': 'agent',
  'agent-events': 'agent',
  'agent-errors': 'agent',
  'python-options': 'python',
  'mcp-tools': 'mcp',
  'merchant-options': 'merchant',
  'merchant-test': 'merchant',
  'protocol-402': 'protocol',
  'protocol-pay': 'protocol',
  'protocol-settle': 'protocol',
}

function Sidebar({ active, onPick }: { active: string; onPick?: () => void }) {
  return (
    <nav aria-label="Documentation" className="space-y-8 text-sm">
      {docsNav.map((group) => (
        <div key={group.title}>
          <p className="type-label text-muted">{group.title}</p>
          <ul className="mt-3 space-y-0.5 border-l border-taupe/50">
            {group.items.map((item) => (
              <li key={item.id}>
                <Link
                  to={pathOf(item.id)}
                  onClick={onPick}
                  aria-current={active === item.id ? 'page' : undefined}
                  className={cn(
                    '-ml-px block border-l py-1.5 pl-4 transition-colors',
                    item.label.startsWith('@') && 'font-mono text-[0.8125rem]',
                    active === item.id ? 'border-charcoal text-charcoal' : 'border-transparent text-muted hover:text-charcoal',
                  )}
                >
                  {item.label}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  )
}

/** The end of every page: back to the one before, on to the next. */
function PageNav({ index }: { index: number }) {
  const previous = flat[index - 1]
  const next = flat[index + 1]
  return (
    <nav aria-label="Pages" className="mt-20 flex max-w-3xl flex-col-reverse gap-3 border-t border-taupe/50 pt-8 sm:flex-row sm:items-center sm:justify-between">
      {previous ? (
        <Button to={pathOf(previous.id)} variant="outline" leadingIcon={ArrowLeft} className="w-full sm:w-auto">
          {previous.label}
        </Button>
      ) : (
        <span />
      )}
      {next ? (
        <Button to={pathOf(next.id)} variant="accent" icon={ArrowRight} className="w-full sm:w-auto">
          Next: {next.label}
        </Button>
      ) : (
        <Button to="/app/developers" variant="accent" icon={ArrowRight} className="w-full sm:w-auto">
          Open the developer console
        </Button>
      )}
    </nav>
  )
}

function Footer() {
  return (
          <div className="mt-20 max-w-3xl border-t border-taupe/50 pt-8 text-sm text-muted">
            Something unclear or missing? <Ext href={`${REPO}/issues`}>Open an issue</Ext> or{' '}
            <Link to="/contact" className="underline underline-offset-4">contact us</Link>. Source:{' '}
            <Ext href={REPO}>github.com/m2moryne/Oryne</Ext>. All packages are MIT licensed.
          </div>
  )
}

export default function Docs() {
  const { page = 'introduction' } = useParams()
  const { hash } = useLocation()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const index = flat.findIndex((item) => item.id === page)
  const current = flat[index]
  usePageMeta({
    ...publicPages.docs,
    title: index <= 0 ? publicPages.docs.title : `${current.label} | Oryne docs`,
    path: pathOf(page),
  })

  // Links made before the docs had a page per section (/docs#mandates) land on the right page.
  if (page === 'introduction' && hash && pageOfId[hash.slice(1)] && pageOfId[hash.slice(1)] !== 'introduction') {
    return <Navigate to={`${pathOf(pageOfId[hash.slice(1)])}${hash}`} replace />
  }
  if (index < 0) return <Navigate to="/docs" replace />

  /** Links between pages move inside the app instead of reloading it. */
  const follow = (event: React.MouseEvent) => {
    const link = (event.target as HTMLElement).closest('a')
    const href = link?.getAttribute('href')
    if (!link || !href || !href.startsWith('/docs') || link.target === '_blank') return
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
    event.preventDefault()
    navigate(href)
  }

  return (
    <div className="tone-white pt-(--nav-h)">
      <Container className="grid gap-10 pb-24 pt-10 md:pt-16 lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-16">
        <aside className="lg:sticky lg:top-[calc(var(--nav-h)+2rem)] lg:max-h-[calc(100svh-var(--nav-h)-3rem)] lg:self-start lg:overflow-y-auto">
          <div className="lg:hidden">
            <button
              type="button"
              onClick={() => setOpen(!open)}
              aria-expanded={open}
              className="flex w-full items-center justify-between border border-taupe/50 px-4 py-3 text-sm"
            >
              <span>Contents</span>
              <span className="text-muted">{current.label}</span>
            </button>
            {open && (
              <div className="border border-t-0 border-taupe/50 p-4">
                <Sidebar active={page} onPick={() => setOpen(false)} />
              </div>
            )}
          </div>
          <div className="hidden lg:block">
            <Sidebar active={page} />
          </div>
        </aside>

        <article className="min-w-0" onClick={follow}>
          {page === 'introduction' ? (
            <>
                      <p className="type-label text-muted">Documentation</p>
                      <h1 className="mt-4 text-4xl tracking-[-0.035em] md:text-5xl">Build with Oryne</h1>
                      <p className="type-lede mt-5 max-w-2xl text-muted">
                        Give an agent a wallet it can pay from, inside limits a smart contract enforces. Or charge agents for your
                        API. TypeScript and Python are the reference SDKs; Go, Rust, Java and PHP are in beta.
                      </p>
                      <div className="mt-6 flex flex-wrap gap-2 font-mono text-xs">
                        {['agent', 'mcp', 'merchant', 'core'].map((name) => (
                          <a
                            key={name}
                            href={`https://www.npmjs.com/package/@oryne/${name}`}
                            target="_blank"
                            rel="noreferrer"
                            className="border border-taupe/50 px-2.5 py-1 hover:border-charcoal"
                          >
                            @oryne/{name}
                          </a>
                        ))}
                      </div>
            </>
          ) : (
            <p className="type-label mb-4 text-muted">{current.group}</p>
          )}
          <div key={page} className={page === 'introduction' ? 'mt-16' : ''}>
            {pages[page]()}
          </div>
          <PageNav index={index} />
          <Footer />
        </article>
      </Container>
    </div>
  )
}
