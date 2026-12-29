import { AppWindow, Plus } from 'lucide-react'
import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { CodeBlock, CopyButton } from '../../app/dev/devUi'
import { Dialog, EmptyState, Field, inputClasses, Panel } from '../../app/ui'
import { Button } from '../../components/Button'
import { api, type RegisteredApp } from '../api'
import { useLive } from '../LiveContext'
import { ErrorNote, useAction, useBase } from '../shared'

/** Proof that the developer controls the website, shown to users as "Verified". */
function Verification({ app, onVerified }: { app: RegisteredApp; onVerified: () => void }) {
  const live = useLive()
  const action = useAction()
  const [open, setOpen] = useState(false)
  if (app.verified) {
    return <p className="text-xs text-green">Verified: {app.verification.host}. Users see this on the approval screen.</p>
  }
  if (!app.verification.host) {
    return <p className="text-xs text-muted">Add your website to this app to verify it. Verified apps are trusted more by users.</p>
  }
  return (
    <div className="text-xs">
      <button type="button" onClick={() => setOpen(!open)} className="underline-offset-4 hover:underline">
        {open ? 'Hide' : 'Verify'} {app.verification.host}
      </button>
      <span className="text-muted"> · not verified yet, so users see a warning</span>
      {open && (
        <div className="mt-3 space-y-3 border border-taupe/60 p-4">
          <p className="text-muted">Prove you control the site. Do either one, then press Verify.</p>
          <p>
            <strong>A file:</strong> serve this text at <code className="font-mono">{app.verification.file}</code>
          </p>
          <div className="flex items-center gap-2 border border-taupe/60 px-3 py-2">
            <code className="min-w-0 flex-1 break-all font-mono">{app.verification.token}</code>
            <CopyButton value={app.verification.token} className="text-muted hover:text-charcoal" />
          </div>
          <p>
            <strong>Or a DNS record:</strong>
          </p>
          <code className="block break-all border border-taupe/60 px-3 py-2 font-mono">{app.verification.dns}</code>
          <ErrorNote error={action.error} />
          <Button
            size="sm"
            disabled={action.busy}
            onClick={() =>
              void action.run(async () => {
                await api(`/v1/apps/${app.id}/verify`, { token: live.session?.token, body: {} })
                onVerified()
              })
            }
          >
            {action.busy ? 'Checking…' : 'Verify'}
          </Button>
        </div>
      )}
    </div>
  )
}

const blank = { name: '', description: '', website: '', redirects: '' }

const redirectList = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((line) => line.trim())
    .filter(Boolean)

/**
 * Apps that offer "Connect with Oryne": register one, and its users can
 * approve a wallet connection with limits. Registering gives the app no
 * access to anything; only each user's signature does.
 */
export default function Apps() {
  const live = useLive()
  const token = live.session?.token
  const base = useBase()
  const [apps, setApps] = useState<RegisteredApp[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState<RegisteredApp | 'new' | null>(null)
  const [form, setForm] = useState(blank)
  const action = useAction()

  const load = useCallback(async () => {
    if (!token) return
    try {
      setApps((await api<{ apps: RegisteredApp[] }>('/v1/apps', { token })).apps)
      setError(null)
    } catch (reason) {
      setError((reason as Error).message)
    } finally {
      setLoaded(true)
    }
  }, [token])

  useEffect(() => {
    void load()
  }, [load])

  const open = (app: RegisteredApp | 'new') => {
    setForm(
      app === 'new'
        ? blank
        : { name: app.name, description: app.description, website: app.website, redirects: app.redirectUris.join('\n') },
    )
    action.setError(null)
    setEditing(app)
  }

  const save = (event: FormEvent) => {
    event.preventDefault()
    if (!token || !editing) return
    const body = {
      name: form.name,
      description: form.description,
      website: form.website,
      redirectUris: redirectList(form.redirects),
    }
    void action.run(async () => {
      if (editing === 'new') await api('/v1/apps', { token, body })
      else await api(`/v1/apps/${editing.id}`, { token, method: 'PUT', body })
      setEditing(null)
      await load()
    })
  }

  const remove = (app: RegisteredApp) => {
    if (!token) return
    void action.run(async () => {
      await api(`/v1/apps/${app.id}`, { token, method: 'DELETE' })
      setEditing(null)
      await load()
    })
  }

  const sample = (app: RegisteredApp) => `import { connectWithOryne } from '@oryne/agent'

// In your server, when a user taps "Connect Oryne":
const { url, secret, state } = connectWithOryne({
  clientId: '${app.id}',
  redirectUri: '${app.redirectUris[0]}',
  perTx: '2',       // most per payment, in USDC
  budget: '50',     // most per period
  windowDays: 30,
})
// Keep \`secret\` and \`state\` with this user (your database), then send them to \`url\`.`

  return (
    <div className="space-y-4">
      <h1 className="sr-only">Apps</h1>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-sm text-muted">
          Let your users connect their own Oryne wallet to your app. They approve the limits; the contract enforces them.
          Your app holds an agent key and never their money.
        </p>
        <Button size="sm" leadingIcon={Plus} onClick={() => open('new')}>
          Register an app
        </Button>
      </div>

      <ErrorNote error={error} />

      <Panel title="Your apps" flush>
        {!loaded ? (
          <p className="px-6 py-8 text-sm text-muted">Loading…</p>
        ) : apps.length === 0 ? (
          <EmptyState icon={AppWindow} title="No apps yet" />
        ) : (
          <ul className="divide-y divide-taupe/30">
            {apps.map((app) => (
              <li key={app.id} className="space-y-4 px-5 py-5 md:px-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-lg">{app.name}</p>
                    <p className="mt-1 text-xs text-muted">
                      {app.connections} {app.connections === 1 ? 'user' : 'users'} connected · {app.redirectUris.length}{' '}
                      redirect {app.redirectUris.length === 1 ? 'address' : 'addresses'}
                    </p>
                  </div>
                  <button type="button" onClick={() => open(app)} className="text-xs underline-offset-4 hover:underline">
                    Edit
                  </button>
                </div>
                <Verification app={app} onVerified={load} />
                <div className="flex items-center gap-2 border border-taupe/60 px-3 py-2">
                  <span className="text-xs text-muted">Client ID</span>
                  <code className="min-w-0 flex-1 truncate font-mono text-xs">{app.id}</code>
                  <CopyButton value={app.id} className="text-muted hover:text-charcoal" />
                </div>
                <CodeBlock samples={{ TypeScript: sample(app) }} />
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <p className="text-xs text-muted">
        Connected users appear under <a className="underline underline-offset-4" href={`${base}/agents`}>Agents</a> on their own
        wallet, marked with your app&rsquo;s name. Setup guide: <a className="underline underline-offset-4" target="_blank" rel="noreferrer" href="https://docs.oryne.org/connect">Docs</a>.
      </p>

      <Dialog
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing === 'new' ? 'Register an app' : 'Edit app'}
        description="Users see the name and website on the screen where they approve."
      >
        <form onSubmit={save} className="space-y-5">
          <Field label="App name">
            {(id) => <input id={id} required autoFocus value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} className={inputClasses} />}
          </Field>
          <Field label="What it does with the wallet">
            {(id) => (
              <input
                id={id}
                value={form.description}
                onChange={(event) => setForm({ ...form, description: event.target.value })}
                placeholder="e.g. Books trips and pays for tickets"
                className={inputClasses}
              />
            )}
          </Field>
          <Field label="Website">
            {(id) => (
              <input id={id} value={form.website} onChange={(event) => setForm({ ...form, website: event.target.value })} placeholder="https://example.com" className={inputClasses} />
            )}
          </Field>
          <Field label="Redirect addresses (one per line)">
            {(id) => (
              <textarea
                id={id}
                required
                rows={3}
                value={form.redirects}
                onChange={(event) => setForm({ ...form, redirects: event.target.value })}
                placeholder={'https://example.com/oryne/callback\nmyapp://oryne/callback'}
                className={`${inputClasses} font-mono text-xs`}
              />
            )}
          </Field>
          <p className="text-xs text-muted">
            Where users return after approving. https only (http for localhost while developing), or a custom scheme for a
            mobile app. Matched exactly.
          </p>
          <ErrorNote error={action.error} />
          <div className="flex justify-between gap-3">
            {editing && editing !== 'new' ? (
              <button type="button" onClick={() => remove(editing)} className="text-xs text-burgundy underline-offset-4 hover:underline">
                Remove app
              </button>
            ) : (
              <span />
            )}
            <Button type="submit" size="sm" disabled={action.busy}>
              {action.busy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      </Dialog>
    </div>
  )
}
