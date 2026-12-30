import type { ReactNode } from 'react'
import { CodeBlock } from '../app/dev/devUi'
import { Button } from '../components/Button'
import { PageHero } from '../components/PageHero'
import { Reveal } from '../components/Reveal'
import { Container, type Tone } from '../components/Section'
import { TextLink } from '../components/TextLink'
import { usePageMeta } from '../hooks/usePageMeta'
import { publicPages } from '../lib/seo'
import agent from '../assets/illustrations/agent.webp'
import approvalsTile from '../assets/modules/approvals.webp'
import directoryTile from '../assets/modules/directory.webp'
import integrationsTile from '../assets/modules/integrations.webp'
import mandatesTile from '../assets/modules/mandates.webp'
import merchantTile from '../assets/modules/merchant.webp'
import moneyTile from '../assets/modules/money.webp'
import receiptsTile from '../assets/modules/receipts.webp'
import walletTile from '../assets/modules/wallet.webp'
import activityShot from '../assets/screenshots/activity.webp'
import agentsShot from '../assets/screenshots/agents.webp'
import approvalsShot from '../assets/screenshots/approvals.webp'
import mandateShot from '../assets/screenshots/mandate.webp'
import overviewShot from '../assets/screenshots/overview.webp'
import { ShotTabs, type Shot } from '../components/ShotTabs'
import { cn } from '../lib/cn'

type Module = { image: string; title: string; body: string; stage: 'MVP' | 'Next' }

const modules: Module[] = [
  {
    image: walletTile,
    title: 'Agent wallet',
    body: 'A Soroban smart account you own, unlocked by a passkey, with a backup passkey and a recovery address if you lose it. Agents get session keys, never your key.',
    stage: 'MVP',
  },
  {
    image: mandatesTile,
    title: 'Mandates',
    body: 'A rolling budget, cap per payment, allowed services and expiry for each agent, and one cap for all of them. Checked in __check_auth on every transfer.',
    stage: 'MVP',
  },
  {
    image: approvalsTile,
    title: 'Approvals',
    body: 'Out-of-policy requests come to you. One tap with your passkey signs a one-time allowance on-chain.',
    stage: 'MVP',
  },
  {
    image: receiptsTile,
    title: 'Receipts',
    body: 'Every payment on record: which agent, which service, which transaction on Stellar, and why any was refused. Exports are coming soon.',
    stage: 'MVP',
  },
  {
    image: integrationsTile,
    title: 'MCP server and SDKs',
    body: 'A pay tool for any MCP agent, plus TypeScript and Python SDKs that answer 402s automatically.',
    stage: 'MVP',
  },
  {
    image: merchantTile,
    title: 'Merchant kit',
    body: 'Middleware for Hono, Express, FastAPI and Flask. Price a route; get paid in USDC by agents.',
    stage: 'MVP',
  },
  {
    image: directoryTile,
    title: 'Directory',
    body: 'Services that accept agent payments, with prices, uptime and reputation, searchable by agents themselves.',
    stage: 'Next',
  },
  {
    image: moneyTile,
    title: 'Local money in and out',
    body: 'Fund wallets and pay out through Stellar anchors: bank transfer, cards and mobile money.',
    stage: 'Next',
  },
]

const contractFns = [
  ['add_agent(key, policy)', 'Owner', 'Register an agent session key with its mandate'],
  ['set_policy(key, policy)', 'Owner', 'Change limits; spend so far stays counted'],
  ['set_paused(key, bool)', 'Owner', 'Freeze or resume an agent'],
  ['remove_agent(key)', 'Owner', 'Revoke a key for good'],
  ['approve_once(key, payee, amount, expiry)', 'Owner', 'Allow one out-of-policy payment'],
  ['set_wallet_cap(token, cap)', 'Owner', 'Cap what all agents together may send'],
  ['withdraw(token, to, amount)', 'Owner', 'Move funds out'],
  ['set_backup_passkey(key)', 'Owner', 'Add a second passkey'],
  ['set_recovery_address(address)', 'Owner', 'Choose who may start a change of owner'],
  ['cancel_recovery()', 'Owner', 'Stop a change of owner'],
  ['start_recovery(new owner)', 'Recovery address', 'Start a change of owner, which waits 7 days'],
  ['complete_recovery()', 'Recovery address', 'Make the new owner the owner, after the 7 days'],
  ['__check_auth(payload, sig, contexts)', 'Network', 'Verify the agent and enforce the mandate'],
  ['remaining(key)', 'Anyone', 'What an agent can still send now'],
]

const code = {
  'MCP (Claude, Cursor)': `// claude_desktop_config.json
{
  "mcpServers": {
    "oryne": {
      "command": "npx",
      "args": ["-y", "@oryne/mcp"],
      "env": { "ORYNE_AGENT_SECRET": "S…" }
    }
  }
}
// The agent now has tools: fetch_paid, wallet_status, request_approval, find_service`,
  'Agent SDK': `import { OryneAgent } from '@oryne/agent'

const agent = new OryneAgent({ secret: process.env.ORYNE_AGENT_SECRET })

// fetch() that pays: answers 402 Payment Required with a signed USDC
// transfer from your wallet, inside the mandate, then retries.
const res = await agent.fetch('https://api.lumensearch.example/v1/search?q=stellar')

console.log(await res.json())
console.log((await agent.me(true)).agent.remaining) // what it can still send now`,
  'Python': `import os
from oryne import OryneAgent

agent = OryneAgent(os.environ["ORYNE_AGENT_SECRET"])

# The same SDK for Python agents: LangChain, CrewAI or a plain script.
res = agent.fetch("https://api.lumensearch.example/v1/search", params={"q": "stellar"})

print(res.json())
print(agent.me(refresh=True)["agent"]["remaining"])  # what it can still send now`,
  'Merchant middleware': `import express from 'express'
import { expressPaywall } from '@oryne/merchant'

const app = express()
const pay = expressPaywall({
  payTo: process.env.STELLAR_ADDRESS,
  facilitator: 'https://testnet-apiv1.oryne.org/v1/x402',
})

// Agents pay 0.008 USDC per call. Settles to your Stellar address.
app.get('/v1/search', pay('0.008'), search)

app.listen(3000)`,
}

function Band({
  tone = 'white',
  labelledBy,
  children,
  className,
}: {
  tone?: Tone
  labelledBy: string
  children: ReactNode
  className?: string
}) {
  return (
    <section aria-labelledby={labelledBy} className={`tone-${tone}`}>
      <Container className={cn('py-20 md:py-28', className)}>{children}</Container>
    </section>
  )
}

/** One box in the architecture drawing. */
function Node({ title, note, strong }: { title: string; note: string; strong?: boolean }) {
  return (
    <div className={cn('border p-4', strong ? 'border-cream' : 'border-line')}>
      <p className="text-sm font-medium">{title}</p>
      <p className="mt-1 text-xs leading-relaxed text-muted">{note}</p>
    </div>
  )
}

const Arrow = ({ label }: { label: string }) => (
  <p className="type-label flex items-center justify-center gap-2 py-3 text-center text-muted">
    <span aria-hidden="true">↓</span> {label}
  </p>
)

const dashboard: Shot[] = [
  {
    id: 'overview',
    label: 'Overview',
    src: overviewShot,
    width: 1800,
    height: 918,
    alt: 'The dashboard overview: a balance of 499.66 USDC, 10 payments made by agents, 2 active agents and 1 approval waiting.',
    caption: 'Your balance, what your agents have paid, and what is waiting for you.',
  },
  {
    id: 'agents',
    label: 'Agents',
    src: agentsShot,
    width: 1800,
    height: 445,
    alt: 'Two agents, Research agent and Claude, each with how much of its budget it has spent and its limits.',
    caption: 'Every agent with what it has spent against its budget, and its limits.',
  },
  {
    id: 'mandate',
    label: 'Mandate',
    src: mandateShot,
    width: 1800,
    height: 1220,
    alt: 'An agent’s page with its budget, its payments including one refused for being over the per-payment limit, and the mandate form.',
    caption: 'Set the limits: per payment, budget, days and who it may pay. The contract on Stellar enforces them.',
  },
  {
    id: 'approvals',
    label: 'Approvals',
    src: approvalsShot,
    width: 1800,
    height: 409,
    alt: 'An approval waiting: Claude asks to pay 30 USDC for a research report, over its per-payment limit, with Decline and Approve once buttons.',
    caption: 'When an agent asks for more than its limit, it waits here. You approve it once, or decline.',
  },
  {
    id: 'activity',
    label: 'Activity',
    src: activityShot,
    width: 1800,
    height: 1053,
    alt: 'A list of payments: settled ones with their transaction, and two refused as over the per-payment limit.',
    caption: 'Every payment, settled or refused, with the reason and a link to the transaction.',
  },
]

export default function Product() {
  usePageMeta(publicPages.product)

  return (
    <>
      <PageHero
        art={agent}
        title="A wallet for every agent, and a contract that keeps it honest."
        lede="Oryne is a small set of parts that fit together: a smart wallet you own on Stellar, mandates enforced inside it, tools that let any agent pay, and a kit that lets any service get paid."
      >
        <div className="grid gap-4 sm:inline-grid sm:grid-cols-2">
          <Button to="/app">
            Open the dashboard
          </Button>
          <TextLink to="/app/developers">
            For developers
          </TextLink>
        </div>
      </PageHero>

      <Band labelledBy="dashboard-title" className="pt-0 md:pt-0">
        <h2 id="dashboard-title" className="type-statement max-w-[16ch]">
          The dashboard, in Test mode.
        </h2>
        <div className="mt-12">
          <ShotTabs shots={dashboard} note="Test USDC on Stellar testnet" />
        </div>
      </Band>

      <Band labelledBy="modules-title" className="pt-0 md:pt-0">
        <h2 id="modules-title" className="sr-only">
          What is in it
        </h2>
        <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {modules.map((module) => (
            <li key={module.title} className="flex flex-col border border-line bg-white">
              <div className="relative bg-code">
                <img src={module.image} alt="" width={800} height={600} loading="lazy" className="block h-auto w-full" />
              </div>
              <div className="flex flex-1 flex-col p-6">
                <div className="flex items-baseline justify-between gap-3">
                  <h3 className="text-lg tracking-[-0.01em]">{module.title}</h3>
                  <span
                    className={cn(
                      'shrink-0 text-[0.6875rem] font-medium uppercase tracking-[0.14em]',
                      module.stage === 'MVP' ? 'text-charcoal' : 'text-muted',
                    )}
                  >
                    {module.stage === 'MVP' ? 'In the MVP' : 'Next'}
                  </span>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-muted">{module.body}</p>
              </div>
            </li>
          ))}
        </ul>
      </Band>

      <Band tone="navy" labelledBy="architecture-title">
        <div className="grid gap-y-14 lg:grid-cols-12 lg:gap-x-8">
          <Reveal className="lg:col-span-5">
            <h2 id="architecture-title" className="type-statement max-w-[12ch]">
              Where the trust sits.
            </h2>
            <p className="type-lede mt-8 max-w-md text-muted">
              Everything that decides whether money moves is on-chain. Everything Oryne runs
              off-chain (the API, receipts, the directory, webhooks) makes it pleasant to
              use, but cannot spend a cent.
            </p>
          </Reveal>

          <Reveal delay={120} className="lg:col-span-6 lg:col-start-7">
            <figure>
              <figcaption className="sr-only">
                The owner controls the agent wallet with a passkey. The agent signs payments with a
                session key. The wallet contract checks every payment against the mandate, then USDC
                moves to the service over x402. Oryne's servers only record and notify.
              </figcaption>
              <div aria-hidden="true">
                <div className="grid grid-cols-2 gap-3">
                  <Node title="You" note="Passkey. Sets mandates, approves, withdraws." />
                  <Node title="Your agent" note="Session key. Can only request transfers." />
                </div>
                <Arrow label="owner calls · agent signs" />
                <Node
                  strong
                  title="Agent wallet contract (Soroban)"
                  note="Holds USDC. __check_auth enforces token, payee, per-payment cap, budget, expiry, pause."
                />
                <Arrow label="USDC transfer · x402" />
                <div className="grid grid-cols-2 gap-3">
                  <Node title="Service" note="Paid in ~5 s. Uses the Oryne merchant kit or any x402 server." />
                  <Node title="Stellar ledger" note="The public record of every payment and mandate change." />
                </div>
                <div className="mt-8 border border-dashed border-line p-4">
                  <p className="type-label text-muted">Off-chain, run by Oryne</p>
                  <p className="mt-2 text-sm leading-relaxed text-muted">
                    API and dashboard · receipts · approvals and webhooks ·
                    directory · MCP server · x402 facilitator with fee sponsorship
                  </p>
                </div>
              </div>
            </figure>
          </Reveal>
        </div>
      </Band>

      <Band labelledBy="code-title">
        <div className="grid gap-y-10 lg:grid-cols-12 lg:gap-x-8">
          <div className="lg:col-span-4">
            <h2 id="code-title" className="text-3xl tracking-[-0.03em] md:text-4xl">
              A few lines on each side.
            </h2>
            <p className="mt-5 leading-relaxed text-muted">
              Agents pay with the MCP server or the SDK. Services charge with the middleware. Both
              speak x402, so either side also works with tools that aren&rsquo;t ours.
            </p>
          </div>
          <div className="lg:col-span-8">
            <CodeBlock samples={code} />
          </div>
        </div>
      </Band>

      <Band labelledBy="contract-title" className="pt-0 md:pt-0">
        <div className="flex flex-wrap items-end justify-between gap-6">
          <h2 id="contract-title" className="text-3xl tracking-[-0.03em] md:text-4xl">
            The contract, in full.
          </h2>
          <p className="text-sm text-muted">Open source · contracts/agent-wallet · Rust, Soroban SDK</p>
        </div>
        <div className="mt-8 overflow-x-auto border border-line">
          <table className="w-full min-w-[40rem] text-left text-sm">
            <thead>
              <tr className="type-label border-b border-line text-muted">
                <th scope="col" className="px-5 py-3 font-medium">Function</th>
                <th scope="col" className="px-5 py-3 font-medium">Who</th>
                <th scope="col" className="px-5 py-3 font-medium">What it does</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-taupe/40">
              {contractFns.map(([fn, who, what]) => (
                <tr key={fn}>
                  <td className="px-5 py-3 font-mono text-[0.8125rem]">{fn}</td>
                  <td className="px-5 py-3 text-muted">{who}</td>
                  <td className="px-5 py-3">{what}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Band>
    </>
  )
}
