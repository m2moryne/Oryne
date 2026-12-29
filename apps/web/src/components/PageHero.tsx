import type { ReactNode } from 'react'
import { cn } from '../lib/cn'
import { Container } from './Section'

/** The opening of an inner page: a large title and a short lede. */
export function PageHero({
  title,
  lede,
  fill,
  art,
  children,
}: {
  title: ReactNode
  lede: ReactNode
  /** Take the whole first screen, with the content centred in it. */
  fill?: boolean
  /** An illustration beside the text on wide screens (see src/assets/illustrations). */
  art?: string
  /** Actions or extras under the lede. */
  children?: ReactNode
}) {
  return (
    <section aria-labelledby="page-title" className={cn('tone-white pt-(--nav-h)', fill && 'flex min-h-svh flex-col')}>
      <Container className={cn('pb-16 pt-20 md:pb-24 md:pt-28', fill && 'flex flex-1 flex-col justify-center md:pt-20')}>
        <div className={cn(art && 'grid items-center gap-x-8 gap-y-12 lg:grid-cols-12')}>
          <div className={cn(art && 'lg:col-span-7')}>
            <h1 id="page-title" className="type-statement max-w-[18ch]">
              {title}
            </h1>
            <p className="type-lede mt-8 max-w-2xl text-muted">{lede}</p>
            {children && <div className="mt-10">{children}</div>}
          </div>
          {art && (
            <img
              src={art}
              alt=""
              width={1200}
              height={900}
              className="mx-auto h-auto w-full max-w-xl lg:col-span-5 lg:max-w-none"
            />
          )}
        </div>
      </Container>
    </section>
  )
}
