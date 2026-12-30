import { Reveal } from '../../components/Reveal'
import { Section } from '../../components/Section'

const facts = [
  { value: '~5 s', label: 'Settlement', note: 'Final, not pending. No chargebacks.' },
  { value: '0', label: 'Network fees for you', note: 'Oryne pays Stellar’s fee on every payment.' },
  { value: 'USDC', label: 'Native, not bridged', note: 'Issued on Stellar by Circle.' },
  { value: 'Anchors', label: 'Coming soon', note: 'Fund wallets and pay out in local currency.' },
]

export function OnStellar() {
  return (
    <Section id="stellar" labelledBy="stellar-title" tone="navy">
      <Reveal>
        <h2 id="stellar-title" className="type-statement max-w-[12ch]">
          Settled on Stellar.
        </h2>
      </Reveal>
      <Reveal delay={120}>
        <p className="type-lede mt-10 max-w-lg text-muted">
          Machine payments are tiny and constant, so they need a network where paying a cent still makes sense. Oryne
          speaks x402, the open protocol already live on Stellar, so any service that accepts it on Stellar accepts
          Oryne agents. MPP is coming soon.
        </p>
      </Reveal>
      <Reveal delay={180}>
        <dl className="mt-12 grid grid-cols-2 gap-x-8 gap-y-10 lg:mt-16 lg:grid-cols-4">
          {facts.map((fact) => (
            <div key={fact.label} className="border-t border-line pt-4">
              <dt className="type-label text-muted">{fact.label}</dt>
              <dd className="mt-3 text-3xl tracking-[-0.03em]">{fact.value}</dd>
              <dd className="mt-2 text-sm leading-relaxed text-muted">{fact.note}</dd>
            </div>
          ))}
        </dl>
      </Reveal>
    </Section>
  )
}
