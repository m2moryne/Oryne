import { Plus } from 'lucide-react'
import { Icon } from '../../components/Icon'
import { Reveal } from '../../components/Reveal'
import { Section } from '../../components/Section'

const faqs = [
  {
    question: 'What is Oryne?',
    answer:
      'Oryne is the mandate layer for agent payments on Stellar. It gives an AI agent a wallet it can spend from, and enforces the limits you set (budget, per-payment cap, allowed services, expiry) in a smart contract, so they hold even if the agent or its key is compromised.',
  },
  {
    question: 'Does Oryne hold my money?',
    answer:
      'No. Funds sit in an agent-wallet contract that you own, unlocked by your passkey. Oryne never has custody and cannot move your funds; neither can an agent, beyond its mandate.',
  },
  {
    question: 'Why Stellar?',
    answer:
      'Agent payments are tiny and constant. Stellar settles in about five seconds for a fraction of a cent, has USDC natively, and already runs the open agent-payment protocols x402 and MPP. Its anchor network also lets people fund wallets and cash out in local currency.',
  },
  {
    question: 'What happens when an agent wants to spend more than its limit?',
    answer:
      'The contract refuses the payment and the agent asks you instead. You approve it once with your passkey, which signs a one-time allowance on-chain, or you decline. Nothing moves until you decide.',
  },
  {
    question: 'Which agents work with Oryne?',
    answer:
      'Any agent that can call a tool. The Oryne MCP server plugs into Claude, Cursor and other MCP clients, and the TypeScript and Python SDKs cover everything else.',
  },
  {
    question: 'I run an API. How do I get paid by agents?',
    answer:
      'Add the Oryne middleware to the routes you want to charge for and set a price. Agents get a 402 Payment Required, pay in USDC, and you are paid within seconds. List your API in the services directory so agents can find it.',
  },
  {
    question: 'Can I use Oryne today?',
    answer:
      'Yes, on Stellar testnet with test USDC, free. Sign in, create a wallet, connect an agent and watch it pay. Live mode with real USDC opens on mainnet after the contract audit.',
  },
]

export function Faq() {
  return (
    <Section id="faq" labelledBy="faq-title" tone="white">
      <div className="my-auto grid gap-y-12 lg:grid-cols-12 lg:gap-x-8">
        <Reveal className="lg:col-span-4">
          <div className="lg:sticky lg:top-28">
            <h2 id="faq-title" className="type-statement max-w-[10ch]">
              Questions, answered.
            </h2>
            <p className="type-lede mt-8 max-w-xs text-muted">The short answers to what people ask us first.</p>
          </div>
        </Reveal>

        <Reveal delay={120} className="space-y-3 lg:col-span-8">
          {faqs.map((faq, index) => (
            <details
              key={faq.question}
              name="faq"
              className="group rounded-2xl border border-line transition-colors duration-300 ease-quiet open:bg-charcoal/[0.04] hover:border-charcoal/40"
            >
              <summary className="flex cursor-pointer list-none items-center gap-5 px-6 py-5 md:px-7 [&::-webkit-details-marker]:hidden">
                <span className="type-label tabular-nums text-muted">{String(index + 1).padStart(2, '0')}</span>
                <span className="flex-1 text-base font-medium tracking-[-0.01em] md:text-lg">{faq.question}</span>
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-line text-muted">
                  <Icon icon={Plus} size={16} className="transition-transform duration-300 ease-quiet group-open:rotate-45" />
                </span>
              </summary>
              <p className="max-w-2xl px-6 pb-6 leading-relaxed text-muted md:pl-[4.75rem] md:pr-7">{faq.answer}</p>
            </details>
          ))}
        </Reveal>
      </div>
    </Section>
  )
}
