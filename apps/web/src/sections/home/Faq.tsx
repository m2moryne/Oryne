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
      'Agent payments are tiny and constant. Stellar settles in about five seconds for a fraction of a cent, has USDC natively, and already runs x402, the open agent-payment protocol Oryne uses. Support for MPP, and for funding wallets and cashing out in local currency through Stellar’s anchors, is coming soon.',
  },
  {
    question: 'What happens when an agent wants to spend more than its limit?',
    answer:
      'The contract refuses the payment and the agent asks you instead. You approve it once with your passkey, which signs a one-time allowance on-chain, or you decline. Nothing moves until you decide.',
  },
  {
    question: 'What if I lose my passkey?',
    answer:
      'Prepare for it, and you keep your wallet. Add a backup passkey on another device, which works at once, or a recovery address: another Stellar account that can hand the wallet to a new passkey after 7 days, while you can still cancel. It can’t spend or change your agents. Without either, a lost passkey means a lost wallet, because Oryne can’t open it for you.',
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

        <Reveal delay={120} className="lg:col-span-8">
          {faqs.map((faq) => (
            <details key={faq.question} name="faq" className="group py-1">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-4 text-lg tracking-[-0.01em] md:text-xl [&::-webkit-details-marker]:hidden">
                <span className="transition-opacity duration-300 group-open:font-medium">{faq.question}</span>
                <Icon
                  icon={Plus}
                  size={20}
                  className="shrink-0 text-muted transition-transform duration-300 ease-quiet group-open:rotate-45"
                />
              </summary>
              <p className="max-w-2xl pb-5 leading-relaxed text-muted">{faq.answer}</p>
            </details>
          ))}
        </Reveal>
      </div>
    </Section>
  )
}
