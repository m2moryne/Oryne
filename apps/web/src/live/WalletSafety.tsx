import { KeyRound, LifeBuoy, ShieldCheck } from 'lucide-react'
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Dialog, Field, inputClasses, Meter, Panel } from '../app/ui'
import { Button } from '../components/Button'
import { shortKey } from '../lib/network'
import { api, isAccount, type Intent, type PendingRecovery, type WalletDetail } from './api'
import { useLive } from './LiveContext'
import { createPasskey } from './passkey'
import { AddressLink, ErrorNote, useAction, usd, when } from './shared'

/**
 * What protects the wallet as a whole: the cap on all agents together, and the ways back in after a lost
 * passkey. All of it lives in the wallet contract; older wallets don't have it and can't be changed.
 */

const passkeyUser = (live: ReturnType<typeof useLive>, note: string) => {
  const name = live.user?.email ?? live.session!.address
  return { name: `${name} (${note})`, displayName: `Oryne wallet, ${note}` }
}

function Buttons({ children }: { children: ReactNode }) {
  return <div className="mt-4 flex flex-wrap gap-2">{children}</div>
}

const small = 'text-sm leading-relaxed text-muted'

// ------------------------------------------------------------------ the cap

export function CapPanel({ wallet }: { wallet: WalletDetail }) {
  const live = useLive()
  const action = useAction()
  const [open, setOpen] = useState(false)
  const [amount, setAmount] = useState('')
  const [windowDays, setWindowDays] = useState('30')
  const cap = wallet.cap

  const edit = () => {
    setAmount(cap?.amount ?? '')
    setWindowDays(String(cap?.windowDays ?? 30))
    action.setError(null)
    setOpen(true)
  }
  const save = (event: FormEvent) => {
    event.preventDefault()
    void action
      .run(() =>
        live.sign((token) =>
          api<Intent>(`/v1/wallets/${wallet.id}/cap`, { method: 'PUT', body: { amount, windowDays: Number(windowDays) }, token }),
        ),
      )
      .then((ok) => ok && setOpen(false))
  }

  if (wallet.contractVersion === undefined) return null
  if (wallet.contractVersion < 2) {
    return (
      <Panel title="An earlier wallet contract">
        <p className={small}>
          This wallet keeps working with the limits you set. It was created before backup passkeys, recovery addresses and a
          limit for all agents together existed, and nobody can change a wallet&rsquo;s contract after it is made, so it
          can&rsquo;t have them. Keep your {wallet.owner_kind === 'passkey' ? 'passkey' : 'account’s keys'} safe: nobody can
          open this wallet without {wallet.owner_kind === 'passkey' ? 'it' : 'them'}.
        </p>
      </Panel>
    )
  }
  return (
    <Panel title="Limit for all agents together">
      {cap ? (
        <>
          <Meter spent={Math.max(Number(cap.amount) - Number(cap.remaining), 0)} budget={Number(cap.amount)} />
          <p className={`mt-4 ${small}`}>
            Your agents can still send {usd(cap.remaining)} between them. The limit is {usd(cap.amount)} in any{' '}
            {cap.windowDays === 1 ? 'day' : `${cap.windowDays} days`}, whatever their own budgets add up to.
          </p>
        </>
      ) : (
        <p className={small}>
          Every agent has its own budget, so ten agents can spend ten budgets. Set one limit they all share, and the wallet
          refuses anything past it unless you approve it.
        </p>
      )}
      <Buttons>
        <Button variant="outline" size="sm" leadingIcon={ShieldCheck} onClick={edit} disabled={action.busy}>
          {cap ? 'Change limit' : 'Set a limit'}
        </Button>
        {cap && (
          <Button
            variant="outline"
            size="sm"
            disabled={action.busy}
            onClick={() => void action.run(() => live.sign((token) => api<Intent>(`/v1/wallets/${wallet.id}/cap`, { method: 'DELETE', token })))}
          >
            Remove
          </Button>
        )}
      </Buttons>
      {!open && <ErrorNote error={action.error} />}

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Limit for all agents together"
        description="The most your agents can send between them. Payments you approve count too, but can go over it."
      >
        <form onSubmit={save} className="space-y-5">
          <div className="grid grid-cols-2 gap-3">
            <Field label="USDC">
              {(id) => (
                <input id={id} required inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} className={inputClasses} />
              )}
            </Field>
            <Field label="In any (days)">
              {(id) => (
                <input id={id} required inputMode="numeric" value={windowDays} onChange={(event) => setWindowDays(event.target.value)} className={inputClasses} />
              )}
            </Field>
          </div>
          {!cap && <p className={small}>Counting starts now. What your agents spent before isn&rsquo;t included.</p>}
          <ErrorNote error={action.error} />
          <div className="flex justify-between gap-3">
            <Button variant="outline" size="sm" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={action.busy}>
              {action.busy ? 'Waiting for your signature…' : 'Save and sign'}
            </Button>
          </div>
        </form>
      </Dialog>
    </Panel>
  )
}

// ------------------------------------------------------------------ recovery

export function RecoveryPanel({ wallet }: { wallet: WalletDetail }) {
  const live = useLive()
  const action = useAction()
  const [dialog, setDialog] = useState<'backup' | 'address' | 'lost' | null>(null)
  const [address, setAddress] = useState('')
  const recovery = wallet.recovery
  // Only the account owner sets these, never a teammate.
  if (!recovery || live.member) return null

  const passkey = wallet.owner_kind === 'passkey'
  const next = passkey ? 'passkey' : 'account'
  const close = () => {
    setDialog(null)
    action.setError(null)
  }
  const change = (path: string, init: { method: string; body?: unknown }) =>
    live.sign((token) => api<Intent>(`/v1/wallets/${wallet.id}/${path}`, { ...init, token }))
  const addBackup = () =>
    void action
      .run(async () => {
        const created = await createPasskey(passkeyUser(live, 'backup'))
        await change('backup-passkey', { method: 'PUT', body: created })
      })
      .then((ok) => ok && close())
  const saveAddress = (event: FormEvent) => {
    event.preventDefault()
    void action
      .run(() => change('recovery-address', { method: 'PUT', body: { address: address.trim() } }))
      .then((ok) => ok && close())
  }
  const remove = (path: string) => void action.run(() => change(path, { method: 'DELETE' }))

  return (
    <Panel title={passkey ? 'If you lose your passkey' : 'If you lose your account'}>
      {!recovery.backupPasskey && !recovery.address && (
        <p className="mb-5 text-sm leading-relaxed">
          Right now, losing your {passkey ? 'passkey' : 'account’s keys'} means losing this wallet. Oryne can&rsquo;t open it
          for you. Set up at least one way back in.
        </p>
      )}
      {passkey && (
        <div className="mb-5 border-b border-taupe/40 pb-5">
          <p className="text-sm font-medium">Backup passkey</p>
          <p className={`mt-1 ${small}`}>
            {recovery.backupPasskey
              ? 'Set. It can do everything your first passkey can, at once.'
              : 'A second passkey, on another device or a security key. It can do everything your first one can, at once.'}
          </p>
          <Buttons>
            <Button variant="outline" size="sm" leadingIcon={KeyRound} onClick={() => setDialog('backup')} disabled={action.busy}>
              {recovery.backupPasskey ? 'Replace' : 'Add a backup'}
            </Button>
            {recovery.backupPasskey && (
              <Button variant="outline" size="sm" onClick={() => remove('backup-passkey')} disabled={action.busy}>
                Remove
              </Button>
            )}
          </Buttons>
        </div>
      )}
      <p className="text-sm font-medium">Recovery address</p>
      <p className={`mt-1 ${small}`}>
        {recovery.address ? (
          <>
            <AddressLink address={recovery.address} /> can hand this wallet to a new {next}, 7 days after it starts to. You can
            cancel in that time.
          </>
        ) : (
          `Another Stellar account, yours or of someone you trust. It can hand this wallet to a new ${next}, 7 days after it starts to, and nothing else. You can cancel in that time.`
        )}
      </p>
      <Buttons>
        <Button
          variant="outline"
          size="sm"
          leadingIcon={LifeBuoy}
          disabled={action.busy}
          onClick={() => {
            setAddress('')
            setDialog('address')
          }}
        >
          {recovery.address ? 'Replace' : 'Set an address'}
        </Button>
        {recovery.address && (
          <Button variant="outline" size="sm" onClick={() => remove('recovery-address')} disabled={action.busy}>
            Remove
          </Button>
        )}
      </Buttons>
      {passkey && recovery.address && !recovery.pending && (
        <button type="button" onClick={() => setDialog('lost')} className="mt-5 text-sm underline underline-offset-4">
          I lost my passkey
        </button>
      )}
      {!dialog && <ErrorNote error={action.error} />}

      <Dialog open={dialog === 'backup'} onClose={close} title={recovery.backupPasskey ? 'Replace the backup passkey' : 'Add a backup passkey'}>
        <div className="space-y-5 text-sm leading-relaxed">
          <p>
            When your browser asks where to save it, pick a different place from your first passkey: your phone, a security key
            or another password manager. A backup kept in the same place gets lost with the first one.
          </p>
          <p className="text-muted">
            Anyone who can use this passkey can move your money, so only keep it on something of your own. You then confirm with
            your current passkey.
          </p>
          <ErrorNote error={action.error} />
          <div className="flex justify-between gap-3">
            <Button variant="outline" size="sm" onClick={close}>
              Cancel
            </Button>
            <Button size="sm" onClick={addBackup} disabled={action.busy}>
              {action.busy ? 'Follow your browser…' : 'Create the passkey'}
            </Button>
          </div>
        </div>
      </Dialog>

      <Dialog open={dialog === 'address'} onClose={close} title="Recovery address">
        <form onSubmit={saveAddress} className="space-y-5 text-sm leading-relaxed">
          <Field label="Stellar account" hint="Starts with G. Not the account that owns this wallet, and not an exchange address: it has to be able to sign.">
            {(id) => (
              <input
                id={id}
                required
                autoComplete="off"
                spellCheck={false}
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                className={`${inputClasses} font-mono text-xs`}
              />
            )}
          </Field>
          <p className="text-muted">
            {live.user?.email
              ? 'We email you when it starts a recovery. If it wasn’t you, cancel within 7 days.'
              : 'Your account has no email, so a recovery is only shown here in the dashboard. Look in at least once a week, or choose an account only you control.'}
          </p>
          <ErrorNote error={action.error} />
          <div className="flex justify-between gap-3">
            <Button variant="outline" size="sm" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={action.busy || !isAccount(address.trim())}>
              {action.busy ? 'Waiting for your signature…' : 'Save and sign'}
            </Button>
          </div>
        </form>
      </Dialog>

      {recovery.address && <LostDialog wallet={wallet} address={recovery.address} open={dialog === 'lost'} onClose={close} />}
    </Panel>
  )
}

/** The passkey is gone: a new one is made here, and the recovery account signs the start of the seven days. */
function LostDialog({ wallet, address, open, onClose }: { wallet: WalletDetail; address: string; open: boolean; onClose: () => void }) {
  const live = useLive()
  const action = useAction()
  // Kept if the second step fails, so trying again doesn't leave more unused passkeys behind.
  const [created, setCreated] = useState<{ publicKey: string; credentialId: string } | null>(null)
  const start = () =>
    void action
      .run(async () => {
        const passkey = created ?? (await createPasskey(passkeyUser(live, 'new')))
        setCreated(passkey)
        await live.sign((token) => api<Intent>(`/v1/wallets/${wallet.id}/recovery/start`, { body: { passkey }, token }))
      })
      .then((ok) => ok && onClose())
  return (
    <Dialog open={open} onClose={onClose} title="Recover this wallet">
      <div className="space-y-5 text-sm leading-relaxed">
        <ol className="list-decimal space-y-2 pl-5">
          <li>Create a new passkey on this device.</li>
          <li>
            Sign with your recovery account, <AddressLink address={address} />, in the Varial extension.
          </li>
          <li>After 7 days, come back here and sign once more with the recovery account.</li>
        </ol>
        <p className="text-muted">
          Until then nothing changes: your agents keep paying within their limits, and your old passkey can still cancel.
          {wallet.recovery?.backupPasskey && ' If you have your backup passkey, use that instead. It works right away.'}
        </p>
        <ErrorNote error={action.error} />
        <div className="flex justify-between gap-3">
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" onClick={start} disabled={action.busy}>
            {action.busy ? 'Waiting…' : created ? 'Sign with the recovery account' : 'Create a passkey and sign'}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}

/** Shown on top of every page while the recovery address is taking over the wallet. */
export function RecoveryNotice({ className }: { className?: string }) {
  const live = useLive()
  const action = useAction()
  const wallet = live.wallet
  const pending = wallet?.recovery?.pending
  const seconds = Date.now() / 1000
  if (!wallet || !pending || seconds >= pending.expiresAt) return null
  const ready = seconds >= pending.readyAt
  const call = (step: 'cancel' | 'complete') => () =>
    void action.run(() => live.sign((token) => api<Intent>(`/v1/wallets/${wallet.id}/recovery/${step}`, { body: {}, token })))
  return (
    <div role="alert" className={`border border-burgundy/40 px-4 py-4 text-sm leading-relaxed md:px-6 ${className ?? ''}`}>
      <p className="font-medium">The recovery address is handing this wallet to a new owner</p>
      <p className="mt-1 text-muted">
        New owner: {pending.newOwner ? shortKey(pending.newOwner, 6, 6) : 'a new passkey'}.{' '}
        {ready ? 'The 7 days are over, so it can be completed now.' : `Nothing changes before ${when(pending.readyAt)}.`} If you
        didn&rsquo;t ask for this, cancel it, then replace the recovery address.
      </p>
      {!live.member && (
        <Buttons>
          <Button variant="outline" size="sm" onClick={call('cancel')} disabled={action.busy}>
            {action.busy ? 'Waiting for a signature…' : 'Cancel the recovery'}
          </Button>
          {ready && (
            <Button size="sm" onClick={call('complete')} disabled={action.busy}>
              Complete with the recovery account
            </Button>
          )}
        </Buttons>
      )}
      <ErrorNote error={action.error} />
    </div>
  )
}

// ------------------------------------------------------------------ for the recovery account

type Recoverable = { id: string; name: string; ownerKind: 'account' | 'passkey'; pending: PendingRecovery | null }

/** Wallets the signed-in Stellar account is the recovery address of. Shows nothing when there are none. */
export function Recoveries({ className }: { className?: string }) {
  const live = useLive()
  const [wallets, setWallets] = useState<Recoverable[]>([])
  const account = !!live.session && isAccount(live.session.address) && !live.member
  const token = live.token
  const load = async () => {
    // Older API builds don't have this.
    const data = await api<{ wallets: Recoverable[] }>('/v1/recoveries', { token }).catch(() => ({ wallets: [] }))
    setWallets(data.wallets)
  }
  useEffect(() => {
    if (account) void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, token])
  if (!account || wallets.length === 0) return null
  return (
    <div className={className}>
      <Panel title="Wallets you can recover" flush>
        <ul className="divide-y divide-taupe/30">
          {wallets.map((wallet) => (
            <RecoverableRow key={wallet.id} wallet={wallet} onChange={load} />
          ))}
        </ul>
      </Panel>
    </div>
  )
}

function RecoverableRow({ wallet, onChange }: { wallet: Recoverable; onChange: () => Promise<void> }) {
  const live = useLive()
  const action = useAction()
  const [newOwner, setNewOwner] = useState('')
  const seconds = Date.now() / 1000
  const pending = wallet.pending && seconds < wallet.pending.expiresAt ? wallet.pending : null
  const ready = !!pending && seconds >= pending.readyAt
  const call = (step: 'start' | 'complete', body: unknown) =>
    void action
      .run(() => live.sign((token) => api<Intent>(`/v1/wallets/${wallet.id}/recovery/${step}`, { body, token })))
      .then((ok) => (ok ? onChange() : undefined))
  return (
    <li className="px-5 py-5 text-sm leading-relaxed md:px-6">
      <p className="font-medium">{wallet.name}</p>
      <p className="mt-0.5">
        <AddressLink address={wallet.id} />
      </p>
      {pending ? (
        <>
          <p className="mt-3 text-muted">
            Going to {pending.newOwner ? shortKey(pending.newOwner, 6, 6) : 'a new passkey'}.{' '}
            {ready
              ? `Complete it before ${when(pending.expiresAt)}.`
              : `It can be completed from ${when(pending.readyAt)}. The owner can cancel until it is.`}
          </p>
          {ready && (
            <Buttons>
              <Button size="sm" onClick={() => call('complete', {})} disabled={action.busy}>
                {action.busy ? 'Waiting for your signature…' : 'Complete the recovery'}
              </Button>
            </Buttons>
          )}
        </>
      ) : wallet.ownerKind === 'passkey' ? (
        <p className="mt-3 text-muted">
          A passkey owns this wallet. Its owner signs in to their own Oryne account, opens Wallet and chooses “I lost my
          passkey”. You sign it there with this account.
        </p>
      ) : (
        <form
          className="mt-4 space-y-4"
          onSubmit={(event) => {
            event.preventDefault()
            call('start', { newOwner: newOwner.trim() })
          }}
        >
          <Field label="New owner" hint="The owner’s new Stellar account. After 7 days you sign once more, and the wallet is theirs.">
            {(id) => (
              <input
                id={id}
                required
                autoComplete="off"
                spellCheck={false}
                value={newOwner}
                onChange={(event) => setNewOwner(event.target.value)}
                className={`${inputClasses} font-mono text-xs`}
              />
            )}
          </Field>
          <Button type="submit" variant="outline" size="sm" disabled={action.busy || !isAccount(newOwner.trim())}>
            {action.busy ? 'Waiting for your signature…' : 'Start the 7 days'}
          </Button>
        </form>
      )}
      <ErrorNote error={action.error} />
    </li>
  )
}
