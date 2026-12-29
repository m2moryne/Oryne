import { Bot } from 'lucide-react'
import { Link } from 'react-router-dom'
import { CodeBlock } from '../../app/dev/devUi'
import { allDevPages, devPath } from '../../app/dev/devNav'
import { Panel } from '../../app/ui'
import { Button } from '../../components/Button'
import { Icon } from '../../components/Icon'
import { API_URL } from '../api'
import { useLive } from '../LiveContext'
import { DEV_BASE } from './LiveDevShell'
import { realPages, Value } from './shared'

const comingSoon = allDevPages.filter((page) => page.slug && !realPages.includes(page.slug))

/**
 * The developer console's overview for a real account: this account's wallet
 * and the API's network, and the steps to an agent that pays from code or an
 * MCP client. Everything shown is live.
 */
export default function Overview() {
  const live = useLive()
  const info = live.info
  const facilitator = info?.facilitator ?? `${API_URL}/v1/x402`
  const hasAgents = (live.wallet?.agents.length ?? 0) > 0

  return (
    <div className="space-y-4">
      <h1 className="sr-only">Overview</h1>

      <div className="grid gap-4 xl:grid-cols-[1fr_22rem]">
        <div className="space-y-4">
          <Panel title="1. Connect an agent">
            <p className="text-sm leading-relaxed text-muted">
              Each agent gets its own key and mandate. Its secret key (S…) is shown once when you connect it:
              that's the <span className="font-mono text-charcoal">ORYNE_AGENT_SECRET</span> below.
            </p>
            <div className="mt-4">
              <Button to={hasAgents ? `${DEV_BASE}/agents` : `${DEV_BASE}/agents?connect=1`} size="sm" leadingIcon={Bot}>
                {hasAgents ? 'Your agents' : 'Connect an agent'}
              </Button>
            </div>
          </Panel>

          <Panel title="2. Install the SDK">
            <p className="text-sm leading-relaxed text-muted">
              Add the agent SDK to your project: TypeScript (Node 20 or later) or Python (3.10 or later). The{' '}
              <a target="_blank" rel="noreferrer" href="https://docs.oryne.org/quickstart" className="underline underline-offset-4">
                quickstart
              </a>{' '}
              walks through it end to end.
            </p>
            <div className="mt-4">
              <CodeBlock samples={{ TypeScript: 'npm install @oryne/agent', Python: 'pip install oryne' }} />
            </div>
          </Panel>

          <Panel title="3. Pay from code">
            <p className="text-sm leading-relaxed text-muted">
              <span className="font-mono text-charcoal">agent.fetch()</span> works like fetch. When a service answers
              402 Payment Required, it pays from your wallet within the agent's mandate and retries. Anything outside
              the mandate is refused by the contract, and the agent can ask you to approve it.
            </p>
            <div className="mt-4">
              <CodeBlock
                samples={{
                  TypeScript: `import { OryneAgent } from '@oryne/agent'

const agent = new OryneAgent({
  secret: process.env.ORYNE_AGENT_SECRET!,
  apiUrl: '${API_URL}',
  maxPerRequest: '1', // never pay more than 1 USDC for one request
})

const response = await agent.fetch('https://api.example.com/search?q=stellar')
console.log(await response.json())`,
                  Python: `import os
from oryne import OryneAgent

agent = OryneAgent(
    os.environ["ORYNE_AGENT_SECRET"],
    api_url="${API_URL}",
    max_per_request="1",  # never pay more than 1 USDC for one request
)

response = agent.fetch("https://api.example.com/search", params={"q": "stellar"})
print(response.json())`,
                }}
              />
            </div>
          </Panel>

          <Panel title="4. Or give Claude, Cursor or any MCP client a wallet">
            <p className="text-sm leading-relaxed text-muted">
              The MCP server gives the assistant tools to check its budget, find services, pay and ask you for
              approval. Add it to your client's MCP config:
            </p>
            <div className="mt-4">
              <CodeBlock
                label="claude_desktop_config.json"
                code={`{
  "mcpServers": {
    "oryne": {
      "command": "npx",
      "args": ["-y", "@oryne/mcp"],
      "env": {
        "ORYNE_AGENT_SECRET": "S…",
        "ORYNE_API_URL": "${API_URL}",
        "ORYNE_MAX_PER_REQUEST": "1"
      }
    }
  }
}`}
              />
            </div>
          </Panel>

        </div>

        <div className="space-y-4">
          <Panel title="Your setup">
            {live.wallet && <Value label="Wallet contract" value={live.wallet.id} />}
            <Value label="API" value={API_URL} />
            <Value label="x402 facilitator" value={facilitator} />
            {info && <Value label="USDC token contract" value={info.token} />}
            {info && <Value label="Network passphrase" value={info.networkPassphrase} />}
          </Panel>

          {comingSoon.length > 0 && (
            <Panel title="In development">
            <ul className="space-y-2.5 text-sm">
              {comingSoon.map((page) => (
                <li key={page.slug}>
                  <Link to={devPath(DEV_BASE, page.slug)} className="flex items-center gap-3 text-muted hover:text-charcoal">
                    <Icon icon={page.icon} size={16} />
                    {page.label}
                  </Link>
                </li>
              ))}
            </ul>
            </Panel>
          )}
        </div>
      </div>
    </div>
  )
}
