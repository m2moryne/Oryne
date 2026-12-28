import { AppWindow, Pause, Play, Unplug } from 'lucide-react'
import { useState } from 'react'
import { EmptyState, Panel, StatusPill } from '../../app/ui'
import { Button } from '../../components/Button'
import { api, type Intent, type LiveAgent } from '../api'
import { useLive } from '../LiveContext'
import { ErrorNote, useAction, usd } from '../shared'

type Group = { id: string; name: string; agents: LiveAgent[] }

/**
 * The apps connected to this wallet ("Connect with Oryne"), one row per app.
 * Pausing or removing an app acts on all of its connections, each one signed
 * onto the wallet.
 */
export default function LiveApps() {
  const live = useLive()
  const action = useAction()
  const [progress, setProgress] = useState<string | null>(null)
  const agents = (live.wallet?.agents ?? []).filter((agent) => agent.app)
  const groups: Group[] = []
  for (const agent of agents) {
    const found = groups.find((group) => group.id === agent.app!.id)
    if (found) found.agents.push(agent)
    else groups.push({ id: agent.app!.id, name: agent.app!.name, agents: [agent] })
  }

  /** Runs one signed change per connection, stopping at the first one that fails. */
  const eachAgent = (group: Group, verb: string, change: (agent: LiveAgent) => (token: string) => Promise<Intent>) =>
    action.run(async () => {
      for (const [index, agent] of group.agents.entries()) {
        setProgress(group.agents.length > 1 ? `${verb} ${index + 1} of ${group.agents.length}: waiting for your signature…` : 'Waiting for your signature…')
        await live.sign(change(agent))
      }
      setProgress(null)
    }).finally(() => setProgress(null))

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-3xl tracking-[-0.03em]">Connected apps</h1>
        <p className="mt-2 max-w-xl text-sm text-muted">
          Apps you have let pay from this wallet. Each one can only spend inside the limits you approved, and you can pause
          or disconnect it here at any time.
        </p>
      </div>

      <ErrorNote error={action.error} />
      {progress && <p className="text-sm text-muted">{progress}</p>}

      <Panel title="Apps" flush>
        {groups.length === 0 ? (
          <EmptyState icon={AppWindow} title="No apps connected yet" />
        ) : (
          <ul className="divide-y divide-taupe/30">
            {groups.map((group) => {
              const paused = group.agents.every((agent) => agent.status === 'paused')
              const spent = group.agents.reduce(
                (sum, agent) => sum + (agent.remaining !== undefined ? Math.max(Number(agent.budget) - Number(agent.remaining), 0) : 0),
                0,
              )
              const budget = group.agents.reduce((sum, agent) => sum + Number(agent.budget), 0)
              return (
                <li key={group.id} className="flex flex-wrap items-center gap-x-6 gap-y-3 px-5 py-5 md:px-6">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-3">
                      <p className="truncate text-lg">{group.name}</p>
                      <StatusPill status={paused ? 'paused' : 'active'} />
                    </div>
                    <p className="mt-1 text-xs text-muted">
                      {group.agents.length} {group.agents.length === 1 ? 'connection' : 'connections'} · spent{' '}
                      {usd(String(spent.toFixed(2)))} of {usd(String(budget.toFixed(2)))} this period
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      leadingIcon={paused ? Play : Pause}
                      disabled={action.busy}
                      onClick={() =>
                        void eachAgent(group, paused ? 'Resuming' : 'Pausing', (agent) => (token) =>
                          api<Intent>(`/v1/wallets/${agent.wallet}/agents/${agent.publicKey}/pause`, { body: { paused: !paused }, token }),
                        )
                      }
                    >
                      {paused ? 'Resume' : 'Pause'}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      leadingIcon={Unplug}
                      disabled={action.busy}
                      onClick={() =>
                        void eachAgent(group, 'Disconnecting', (agent) => (token) =>
                          api<Intent>(`/v1/wallets/${agent.wallet}/agents/${agent.publicKey}`, { method: 'DELETE', token }),
                        )
                      }
                    >
                      Disconnect
                    </Button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </Panel>
    </div>
  )
}
