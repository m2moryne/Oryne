import { ShieldCheck, TriangleAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Panel } from '../../app/ui'
import { Button } from '../../components/Button'
import { Icon } from '../../components/Icon'
import { api, type Intent } from '../api'
import { useLive } from '../LiveContext'
import { ErrorNote, useAction, usd } from '../shared'

type AppInfo = { id: string; name: string; description: string; website: string; verified: boolean; redirectOnWebsite: boolean | null }

const AGENT_KEY = /^G[A-Z2-7]{55}$/
const AMOUNT = /^\d+(\.\d{1,7})?$/

const hostOf = (address: string) => {
  try {
    const url = new URL(address)
    return url.host || url.protocol
  } catch {
    return address
  }
}

/** Sends the user back to the app, with the outcome in the query (never a secret: the app made its own key). */
function returnTo(redirectUri: string, params: Record<string, string>) {
  const url = new URL(redirectUri)
  for (const [key, value] of Object.entries(params)) if (value) url.searchParams.set(key, value)
  window.location.assign(url.toString())
}

/**
 * "Connect with Oryne": an app asks to spend from this wallet, within limits.
 * The user sees who is asking and exactly what they would sign; the contract
 * then enforces those limits, whatever the app does.
 */
export default function LiveConnect() {
  const live = useLive()
  const action = useAction()
  const [params] = useSearchParams()
  const [app, setApp] = useState<AppInfo | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [finished, setFinished] = useState(false)

  const clientId = params.get('client_id') ?? ''
  const redirectUri = params.get('redirect_uri') ?? ''
  const agent = params.get('agent') ?? ''
  const state = params.get('state') ?? ''
  const perTx = params.get('per_tx') ?? ''
  const budget = params.get('budget') ?? ''
  const windowDays = Number(params.get('window_days') ?? '30')
  const expires = Number(params.get('expires') ?? '0') || 0
  const payees = (params.get('payees') ?? '').split(',').map((payee) => payee.trim()).filter(Boolean)
  const label = (params.get('name') ?? '').slice(0, 80)

  useEffect(() => {
    let cancelled = false
    const invalid = !clientId || !redirectUri
      ? 'This link is missing the app or where to return to.'
      : !AGENT_KEY.test(agent)
        ? 'This link has no valid agent key.'
        : !AMOUNT.test(perTx) || !AMOUNT.test(budget) || Number(perTx) <= 0 || Number(budget) < Number(perTx)
          ? 'This link has invalid limits.'
          : !(windowDays > 0 && windowDays <= 3650)
            ? 'This link has an invalid period.'
            : null
    if (invalid) {
      setProblem(invalid)
      return
    }
    api<{ app: AppInfo }>(`/v1/connect/apps/${encodeURIComponent(clientId)}?redirect_uri=${encodeURIComponent(redirectUri)}`)
      .then((data) => !cancelled && setApp(data.app))
      .catch((reason) => !cancelled && setProblem((reason as Error).message))
    return () => {
      cancelled = true
    }
  }, [clientId, redirectUri, agent, perTx, budget, windowDays])

  const approve = () =>
    action.run(async () => {
      if (!app || !live.wallet) return
      const walletId = live.wallet.id
      const hash = await live.sign((token) =>
        api<Intent>(`/v1/wallets/${walletId}/agents`, {
          body: {
            publicKey: agent,
            name: label || app.name,
            kind: 'App',
            perTx,
            budget,
            windowDays,
            payees,
            expiresAt: expires,
            appId: app.id,
          },
          token,
        }),
      )
      setFinished(true)
      returnTo(redirectUri, { wallet: walletId, agent, tx: hash, state })
    })

  const deny = () => returnTo(redirectUri, { error: 'access_denied', state })

  if (problem) {
    return (
      <div className="mx-auto max-w-xl space-y-4 py-8">
        <h1 className="text-3xl tracking-[-0.03em]">Can&rsquo;t connect</h1>
        <p className="flex gap-3 border border-burgundy/40 px-4 py-3 text-sm">
          <Icon icon={TriangleAlert} size={18} className="mt-0.5 shrink-0 text-burgundy" />
          {problem}
        </p>
        <p className="text-sm text-muted">Nothing was changed on your wallet. Go back to the app and try again.</p>
      </div>
    )
  }

  if (!app) return <p className="py-16 text-center text-sm text-muted">Checking the app…</p>

  const walletReady = Boolean(live.wallet)
  const duplicate = live.wallet?.agents.some((existing) => existing.publicKey === agent)

  return (
    <div className="mx-auto max-w-xl space-y-4 py-4 md:py-8">
      <div>
        <p className="type-label text-muted">Connect with Oryne</p>
        <h1 className="mt-3 text-3xl tracking-[-0.03em]">{app.name} wants to spend from your wallet</h1>
        <p className="mt-3 text-sm text-muted">
          {app.description || 'It will pay for things on your behalf, only inside the limits below.'}
        </p>
      </div>

      <Panel title="Who is asking">
        <dl className="space-y-2 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-muted">App</dt>
            <dd>{app.name}</dd>
          </div>
          {app.website && (
            <div className="flex justify-between gap-4">
              <dt className="text-muted">Website</dt>
              <dd className="flex items-center gap-2 truncate">
                {hostOf(app.website)}
                {app.verified ? (
                  <span className="border border-green px-1.5 py-0.5 text-[0.6875rem] font-medium text-green">Verified</span>
                ) : (
                  <span className="border border-taupe px-1.5 py-0.5 text-[0.6875rem] text-muted">Not verified</span>
                )}
              </dd>
            </div>
          )}
          <div className="flex justify-between gap-4">
            <dt className="text-muted">You return to</dt>
            <dd className="truncate">{hostOf(redirectUri)}</dd>
          </div>
        </dl>
        {app.redirectOnWebsite === false && (
          <p className="mt-4 flex gap-2 border border-burgundy/40 px-3 py-2 text-xs text-burgundy">
            <Icon icon={TriangleAlert} size={14} className="mt-0.5 shrink-0" />
            You will be sent to {hostOf(redirectUri)}, which is not the app&rsquo;s own website. Only continue if you expect that.
          </p>
        )}
        <p className="mt-4 text-xs text-muted">
          {app.verified
            ? `Oryne checked that ${hostOf(app.website)} belongs to this app's developer. That is not an endorsement.`
            : 'Oryne has not verified who runs this app.'}{' '}
          Only continue if you started this from {app.name} and trust it with this much.
        </p>
      </Panel>

      <Panel title="What you would allow">
        <dl className="space-y-2 text-sm">
          <div className="flex justify-between gap-4">
            <dt className="text-muted">Most per payment</dt>
            <dd className="tabular-nums">{usd(perTx)}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted">Most in total</dt>
            <dd className="tabular-nums">
              {usd(budget)} every {windowDays === 1 ? 'day' : `${windowDays} days`}
            </dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted">Can pay</dt>
            <dd>{payees.length ? `${payees.length} listed ${payees.length === 1 ? 'address' : 'addresses'}` : 'Any service'}</dd>
          </div>
          <div className="flex justify-between gap-4">
            <dt className="text-muted">Stops working</dt>
            <dd>{expires ? new Date(expires * 1000).toLocaleDateString() : 'When you remove it'}</dd>
          </div>
        </dl>
        <p className="mt-4 flex gap-2 text-xs text-muted">
          <Icon icon={ShieldCheck} size={14} className="mt-0.5 shrink-0" />
          The limits are enforced by the contract on Stellar, not by the app or by Oryne. Anything over them is refused,
          or waits for you to approve it. You can pause or remove the app from Agents at any time.
        </p>
      </Panel>

      {duplicate && <p className="border border-burgundy/40 px-4 py-2.5 text-sm text-burgundy">This app is already connected to your wallet.</p>}
      {!walletReady && <p className="text-sm text-muted">Create your wallet first, then come back to this page.</p>}
      <ErrorNote error={action.error} />

      <div className="flex justify-between gap-3">
        <Button variant="outline" size="sm" onClick={deny} disabled={action.busy || finished}>
          Not now
        </Button>
        <Button size="sm" onClick={() => void approve()} disabled={action.busy || finished || !walletReady || duplicate}>
          {finished ? 'Returning to the app…' : action.busy ? 'Waiting for your signature…' : 'Approve and connect'}
        </Button>
      </div>
    </div>
  )
}
