import network from '../assets/illustrations/network.webp'
import connectShot from '../assets/screenshots/connect.webp'
import { Reveal } from '../components/Reveal'
import { PageHero } from '../components/PageHero'
import { Container, Section } from '../components/Section'
import { usePageMeta } from '../hooks/usePageMeta'
import { publicPages } from '../lib/seo'
import { Choice, Field, FormspreeForm } from '../sections/contact/FormspreeForm'

const kinds = [
  {
    title: 'Apps and agent platforms',
    text: 'Let your users give your app a wallet with limits. “Connect with Oryne” is a consent screen, a few lines of code, and a payment limit your users set themselves.',
  },
  {
    title: 'Services and APIs',
    text: 'Charge agents per call in USDC with a few lines of middleware, and be one of the first services agents can find and pay.',
  },
  {
    title: 'Wallets, anchors and payment infrastructure',
    text: 'Fund and cash out in local currency, custody, compliance and on-ramps: the parts that turn Stellar USDC into money people can use.',
  },
  {
    title: 'Research, ecosystem and community',
    text: 'Security reviewers, protocol authors (x402, MPP), Stellar ecosystem programmes and anyone building the standards agents will pay by.',
  },
]

const offers = [
  ['Direct line to the team', 'You talk to the people who write the contract and the SDKs.'],
  ['Early access', 'New integration surfaces, such as Connect and the language SDKs, before they are announced.'],
  ['Integration help', 'We help with the first integration, and write the docs for it with you.'],
  ['Shared launch', 'A joint announcement, example and listing when it works.'],
]

export default function Partners() {
  usePageMeta(publicPages.partners)

  return (
    <>
      <PageHero
        art={network}
        title="Build the machine economy with us."
        lede="Oryne gives AI agents wallets with limits enforced on Stellar. We are looking for teams that want their users, services or infrastructure to work with it."
      />

      <Section id="kinds" labelledBy="kinds-title" tone="white">
        <Reveal>
          <h2 id="kinds-title" className="type-statement max-w-[16ch]">
            Who we want to work with.
          </h2>
        </Reveal>
        <Reveal delay={120} className="mt-14">
          <ul className="divide-y divide-line border-y border-line">
            {kinds.map((kind, index) => (
              <li key={kind.title} className="grid gap-x-8 gap-y-2 py-6 lg:grid-cols-12 lg:items-baseline">
                <span className="type-label tabular-nums text-muted lg:col-span-1">{String(index + 1).padStart(2, '0')}</span>
                <h3 className="text-xl tracking-[-0.02em] lg:col-span-4">{kind.title}</h3>
                <p className="leading-relaxed text-muted lg:col-span-7">{kind.text}</p>
              </li>
            ))}
          </ul>
        </Reveal>
      </Section>

      <Section id="consent" labelledBy="consent-title" tone="cream">
        <div className="grid items-center gap-x-12 gap-y-10 lg:grid-cols-12">
          <Reveal className="lg:col-span-5">
            <h2 id="consent-title" className="type-statement max-w-[12ch]">
              What your users see.
            </h2>
            <p className="type-lede mt-8 max-w-md text-muted">
              With “Connect with Oryne”, your user approves the limits on Oryne’s own screen: how much per payment, how much in
              total, and for how long. The contract enforces them. Your app only ever holds an agent key, never their money.
            </p>
          </Reveal>
          <Reveal delay={120} className="lg:col-span-6 lg:col-start-7">
            <div className="border border-line bg-white shadow-[0_24px_60px_-30px_rgba(32,32,32,0.35)]">
              <img
                src={connectShot}
                alt="Oryne’s consent screen: Voyage, a verified app, asks to spend up to 5 USDC per payment and 100 USDC every 30 days, with Not now and Approve and connect buttons."
                width={1280}
                height={1485}
                loading="lazy"
                className="block h-auto w-full"
              />
            </div>
          </Reveal>
        </div>
      </Section>

      <Section id="offer" labelledBy="offer-title" tone="plum">
        <Reveal>
          <h2 id="offer-title" className="type-statement max-w-[14ch]">
            What partners get.
          </h2>
        </Reveal>
        <Reveal delay={120} className="mt-14">
          <dl className="grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-4">
            {offers.map(([title, text]) => (
              <div key={title} className="border-t border-line pt-4">
                <dt className="font-medium">{title}</dt>
                <dd className="mt-2 text-sm leading-relaxed text-muted">{text}</dd>
              </div>
            ))}
          </dl>
        </Reveal>
      </Section>

      <Section id="apply" labelledBy="apply-title" tone="navy">
        <div className="my-auto grid gap-y-12 lg:grid-cols-12 lg:gap-x-8">
          <Reveal className="lg:col-span-5">
            <h2 id="apply-title" className="type-statement max-w-[10ch]">
              Start a partnership.
            </h2>
            <p className="type-lede mt-8 max-w-sm text-muted">
              Tell us who you are and what you have in mind. A person on our team reads every request.
            </p>
          </Reveal>
          <Reveal delay={120} className="lg:col-span-7">
            <div className="tone-cream border border-taupe p-7 sm:p-10 lg:p-14">
              <FormspreeForm
                endpoint="https://formspree.io/f/mbgywbkl"
                subject="Partnership request (Oryne website)"
                labelledBy="apply-title"
                messageLabel="What would you like to do together?"
                submitLabel="Send request"
              >
                <Field label="Name" name="name" autoComplete="name" />
                <Field label="Work email" name="email" type="email" autoComplete="email" />
                <Field label="Company or project" name="company" autoComplete="organization" />
                <Field label="Website" name="website" type="url" autoComplete="url" optional />
                <Choice label="Kind of partnership" name="kind" options={[...kinds.map((kind) => kind.title), 'Something else']} />
              </FormspreeForm>
            </div>
          </Reveal>
        </div>
      </Section>
    </>
  )
}

export { Container }
