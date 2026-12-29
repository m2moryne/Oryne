import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { Button } from '../../components/Button'
import { EMAIL } from '../../lib/social'

export const fieldClasses =
  'mt-2 block w-full border-b border-line bg-transparent py-3 text-lg outline-none transition-[border-color,box-shadow] duration-300 ease-quiet hover:border-charcoal/60 focus:border-orange-deep focus:shadow-[0_1px_0_0_var(--color-orange-deep)]'

type FieldProps = {
  label: string
  name: string
  type?: string
  autoComplete?: string
  optional?: boolean
}

export function Field({ label, name, type = 'text', autoComplete, optional }: FieldProps) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id} className="type-label flex justify-between text-muted">
        <span>{label}</span>
        {optional && <span>Optional</span>}
      </label>
      <input id={id} name={name} type={type} autoComplete={autoComplete} required={!optional} className={fieldClasses} />
    </div>
  )
}

export function Choice({ label, name, options }: { label: string; name: string; options: string[] }) {
  const id = useId()
  return (
    <div>
      <label htmlFor={id} className="type-label block text-muted">
        {label}
      </label>
      <select id={id} name={name} required defaultValue="" className={`${fieldClasses} cursor-pointer`}>
        <option value="" disabled>
          Choose one
        </option>
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </div>
  )
}

/**
 * A form that posts to Formspree and stays on the page. `endpoint` is the form's
 * Formspree URL; `subject` is the email subject Formspree gives the message.
 */
export function FormspreeForm({
  endpoint,
  subject,
  children,
  messageLabel = 'Message',
  submitLabel = 'Send message',
  labelledBy,
}: {
  endpoint: string
  subject: string
  children: ReactNode
  messageLabel?: string
  submitLabel?: string
  labelledBy: string
}) {
  const messageId = useId()
  const [state, setState] = useState<'idle' | 'sending' | 'sent' | 'failed'>('idle')

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    setState('sending')
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: new FormData(form),
      })
      if (!response.ok) throw new Error(String(response.status))
      form.reset()
      setState('sent')
    } catch {
      setState('failed')
    }
  }

  if (state === 'sent') {
    return (
      <div role="status" className="py-6">
        <p className="text-2xl tracking-[-0.02em]">Thank you. We have it.</p>
        <p className="mt-3 max-w-md leading-relaxed text-muted">
          We read everything and reply to the email you gave us, usually within a few days.
        </p>
        <button type="button" onClick={() => setState('idle')} className="mt-6 text-sm underline underline-offset-4">
          Send another message
        </button>
      </div>
    )
  }

  return (
    <form onSubmit={handleSubmit} aria-labelledby={labelledBy} className="space-y-8">
      <input type="hidden" name="_subject" value={subject} />
      {/* Spam trap: people never see it; bots fill it in. */}
      <input type="text" name="_gotcha" tabIndex={-1} autoComplete="off" className="hidden" />
      {children}

      <div>
        <label htmlFor={messageId} className="type-label block text-muted">
          {messageLabel}
        </label>
        <textarea id={messageId} name="message" rows={4} required className={`${fieldClasses} resize-y`} />
      </div>

      <div className="flex flex-wrap items-center gap-x-8 gap-y-4 pt-2">
        <Button type="submit" variant="accent" disabled={state === 'sending'}>
          {state === 'sending' ? 'Sending…' : submitLabel}
        </Button>
        {state === 'failed' && (
          <p role="alert" className="max-w-xs text-sm leading-relaxed text-burgundy">
            That didn’t send. Try again, or write to {EMAIL}.
          </p>
        )}
      </div>
    </form>
  )
}
