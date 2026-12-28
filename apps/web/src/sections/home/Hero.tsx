import { ArrowRight, Code } from 'lucide-react'
import { Button } from '../../components/Button'
import { Container } from '../../components/Section'
import { HeroField } from './HeroField'

export function Hero() {
  return (
    <section
      aria-labelledby="hero-title"
      className="tone-white relative isolate flex min-h-[88svh] flex-col overflow-hidden pt-(--nav-h)"
    >
      {/* Decorative background, desktop only; hidden, the canvas stops animating. */}
      <div className="absolute inset-0 -z-10 hidden lg:block">
        <HeroField />
      </div>

      <Container className="grid flex-1 items-center py-14 md:py-20 lg:grid-cols-12 lg:gap-x-8">
        <div className="lg:col-span-7">
          <p className="inline-flex items-center gap-2 text-[0.8125rem] font-semibold">
            <span aria-hidden="true" className="size-2 bg-orange" />
            Oryne Pay · Live on Stellar testnet
          </p>
          <h1 id="hero-title" className="type-display mt-6">
            Machines can now pay.
            <span className="mt-3 block text-[0.42em] tracking-[-0.03em] text-muted md:mt-4">
              Within your limits.
            </span>
          </h1>
          <p className="type-lede mt-10 max-w-xl text-muted md:mt-12">
            Oryne is the mandate layer for agent payments on Stellar. Give an AI agent a wallet it
            can spend from, and limits it cannot break: enforced by a smart contract, not a promise.
          </p>
          {/* Equal columns keep both calls to action the same size; on phones they stack full width. */}
          <div className="mt-10 grid gap-4 sm:inline-grid sm:grid-cols-2">
            <Button to="/app/agents?connect=1" variant="accent" icon={ArrowRight}>
              Connect an agent
            </Button>
            <Button to="/app/developers" variant="outline" leadingIcon={Code}>
              For developers
            </Button>
          </div>
        </div>
      </Container>
    </section>
  )
}
