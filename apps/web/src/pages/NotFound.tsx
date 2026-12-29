import wallet from '../assets/illustrations/wallet.webp'
import { Button } from '../components/Button'
import { Container } from '../components/Section'
import { TextLink } from '../components/TextLink'
import { usePageMeta } from '../hooks/usePageMeta'

/** Any address that isn't a page. Not indexed. */
export default function NotFound() {
  usePageMeta({
    title: 'Page not found | Oryne Pay',
    description: 'This page does not exist.',
    path: '/404',
    noindex: true,
  })

  return (
    <section aria-labelledby="nf-title" className="tone-white flex min-h-svh flex-col pt-(--nav-h)">
      <Container className="grid flex-1 items-center gap-x-8 gap-y-12 py-20 lg:grid-cols-12">
        <div className="lg:col-span-7">
        <p aria-hidden="true" className="type-display text-muted">
          402
        </p>
        <h1 id="nf-title" className="type-statement mt-6 max-w-[16ch]">
          This page hasn’t been paid for yet.
        </h1>
        <p className="type-lede mt-8 max-w-md text-muted">There is nothing at this address. It may have moved.</p>
        <div className="mt-10 grid gap-4 sm:inline-grid sm:grid-cols-2">
          <Button to="/">Back to home</Button>
          <TextLink to="/contact">Tell us</TextLink>
        </div>
        </div>
        <img src={wallet} alt="" width={1200} height={900} className="mx-auto h-auto w-full max-w-md lg:col-span-5 lg:max-w-none" />
      </Container>
    </section>
  )
}
