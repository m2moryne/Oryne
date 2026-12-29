import { Check, X } from 'lucide-react'
import { useId, useState } from 'react'
import { cn } from '../lib/cn'
import { Icon } from './Icon'

const POLICY = { perTx: 25, budget: 400, spent: 372.4 }
const payees = [
  { name: 'Lumen Search', allowed: true },
  { name: 'Quill Docs', allowed: true },
  { name: 'Unknown service (GZ7Q…)', allowed: false },
]

/**
 * A try-it-yourself version of the wallet contract's __check_auth: pick a
 * payment and see which rule lets it through or stops it. Runs in the page;
 * the rules match contracts/agent-wallet. A dark card on any section.
 */
export function MandateSimulator({ className }: { className?: string }) {
  const amountId = useId()
  const [amount, setAmount] = useState(12)
  const [payee, setPayee] = useState(payees[0].name)
  const [paused, setPaused] = useState(false)

  const allowed = payees.find((option) => option.name === payee)!.allowed
  const checks = [
    { label: 'Signed by a registered agent key', ok: true, error: 'UnknownAgent' },
    { label: 'Agent is active', ok: !paused, error: 'AgentPaused' },
    { label: 'Payee is on the allowlist', ok: allowed, error: 'PayeeNotAllowed' },
    { label: `At most $${POLICY.perTx} per payment`, ok: amount <= POLICY.perTx, error: 'OverPerTxLimit' },
    {
      label: `Within budget ($${(POLICY.budget - POLICY.spent).toFixed(2)} left of $${POLICY.budget})`,
      ok: POLICY.spent + amount <= POLICY.budget,
      error: 'OverBudget',
    },
  ]
  const failed = checks.find((check) => !check.ok)

  return (
    <div className={cn('tone-charcoal overflow-hidden rounded-2xl bg-ink', className)}>
      <div className="p-6 md:p-7">
        <div className="flex items-end justify-between gap-4">
          <div>
            <label htmlFor={amountId} className="text-xs text-muted">
              Agent tries to pay
            </label>
            <p className="mt-1 text-4xl tracking-[-0.04em] tabular-nums">${amount.toFixed(2)}</p>
          </div>
          <label className="flex cursor-pointer items-center gap-2.5 pb-1.5 text-xs text-muted">
            Owner paused the agent
            <span
              className={cn(
                'relative h-5 w-9 rounded-full transition-colors duration-300',
                paused ? 'bg-orange' : 'bg-cream/25',
              )}
            >
              <input
                type="checkbox"
                checked={paused}
                onChange={(event) => setPaused(event.target.checked)}
                className="peer absolute inset-0 size-full cursor-pointer opacity-0"
              />
              <span
                aria-hidden="true"
                className={cn(
                  'absolute left-0.5 top-0.5 size-4 rounded-full bg-white transition-transform duration-300',
                  paused && 'translate-x-4',
                )}
              />
            </span>
          </label>
        </div>
        <input
          id={amountId}
          type="range"
          min={0.5}
          max={60}
          step={0.5}
          value={amount}
          onChange={(event) => setAmount(Number(event.target.value))}
          className="mt-4 w-full accent-orange"
        />

        <fieldset className="mt-5">
          <legend className="text-xs text-muted">To</legend>
          <div className="mt-2.5 flex flex-wrap gap-2">
            {payees.map((option) => (
              <label
                key={option.name}
                className={cn(
                  'cursor-pointer rounded-full border px-3.5 py-1.5 text-[0.8125rem] transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-orange',
                  payee === option.name ? 'border-cream bg-cream text-ink' : 'border-cream/25 text-cream/80 hover:border-cream/60',
                )}
              >
                <input
                  type="radio"
                  name="sim-payee"
                  checked={payee === option.name}
                  onChange={() => setPayee(option.name)}
                  className="sr-only"
                />
                {option.name}
              </label>
            ))}
          </div>
        </fieldset>
      </div>

      <ul className="space-y-3 border-t border-cream/15 px-6 py-5 text-sm md:px-7">
        {checks.map((check) => (
          <li key={check.label} className={cn('flex items-center gap-3', check.ok ? 'text-cream/80' : 'text-orange')}>
            <span
              className={cn(
                'flex size-5 shrink-0 items-center justify-center rounded-full border',
                check.ok ? 'border-cream/30' : 'border-orange',
              )}
            >
              <Icon icon={check.ok ? Check : X} size={12} />
            </span>
            <span>{check.label}</span>
          </li>
        ))}
      </ul>

      <p
        role="status"
        className={cn(
          'border-t border-cream/15 px-6 py-4 font-mono text-[0.8125rem] leading-relaxed md:px-7',
          failed ? 'text-orange' : 'text-cream/80',
        )}
      >
        {failed
          ? `__check_auth → Error::${failed.error}. The transfer is refused; nothing moves. The agent can ask you to approve it once.`
          : '__check_auth → Ok. USDC transfer authorized; settles on Stellar in about 5 seconds.'}
      </p>
    </div>
  )
}
