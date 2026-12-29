/**
 * Titles and descriptions for every page, in one place. The pages read them at
 * runtime (usePageMeta), and scripts/seo.ts reads them at build time to write
 * sitemap.xml, robots.txt and a pre-filled HTML file per public page, so search
 * engines and link previews see the right title without running JavaScript.
 *
 * No imports here: the build script loads this file directly with Node.
 */

/** Oryne Pay lives on its own subdomain; oryne.org is the company site (Oryne Northbridge Network Limited). */
export const SITE_URL = 'https://pay.oryne.org'

/** The share image for a page (public/og, made by design/og/generate.py). Pages without their own use the home one. */
export function ogImage(path: string) {
  const name = path === '/' ? 'home' : path.split('/')[1]
  const own = ['how-it-works', 'product', 'pricing', 'partners', 'security', 'about', 'vision', 'contact', 'status']
  return `${SITE_URL}/og/${own.includes(name) ? name : 'home'}.png`
}

export type PageMeta = {
  title: string
  description: string
  /** Canonical path. Pages with a dynamic path leave it out and use the current one. */
  path?: string
  /** Keep out of search results: signed-in areas, placeholders. */
  noindex?: boolean
}

/** Public pages, in the order the sitemap lists them. */
export const publicPages = {
  home: {
    path: '/',
    title: 'Oryne Pay | AI agent wallets with limits they can’t break',
    description:
      'Give your AI agent a wallet it can spend from, with a budget, a cap per payment and approved services enforced by a smart contract on Stellar. Not a promise: code.',
  },
  howItWorks: {
    path: '/how-it-works',
    title: 'How Oryne Pay works | Give your AI agent a wallet with limits',
    description:
      'In plain words: how you connect an AI agent to your Oryne wallet, what happens when it pays, and how people use it with Claude, their own agents, apps and paid services.',
  },
  product: {
    path: '/product',
    title: 'Product: Agent wallets, on-chain mandates and approvals | Oryne Pay',
    description:
      'Everything an AI agent needs to pay safely: a wallet you own, spending mandates enforced on Stellar, ask-first approvals, live receipts, an MCP server, agent SDK and merchant kit.',
  },
  vision: {
    path: '/vision',
    title: 'Vision: An economy where software can pay | Oryne Pay',
    description:
      'AI agents are starting to act, not just advise. Oryne on autonomous systems, the payment infrastructure they need, and why the limits must live on-chain.',
  },
  contact: {
    path: '/contact',
    title: 'Contact Oryne Pay | Agent payments, partnerships and research',
    description:
      'Talk to Oryne about agent wallets, accepting payments from AI agents, partnerships or research. Builders, researchers and companies welcome.',
  },
  partners: {
    path: '/partners',
    title: 'Partner with Oryne Pay | Apps, services and infrastructure for agent payments',
    description:
      'Work with Oryne: let your users give your app a wallet with limits, charge agents for your API, or build the payment infrastructure agents need on Stellar.',
  },
  pricing: {
    path: '/pricing',
    title: 'Pricing: No subscription, pay when your agents do | Oryne Pay',
    description:
      'Free for your agents’ first $100 of payments each month, then 0.5% per payment capped at $2. No monthly fee, every feature included, receiving payments always free.',
  },
  about: {
    path: '/about',
    title: 'About Oryne Pay | Wallets for software that pays',
    description:
      'Why Oryne gives AI agents wallets with limits enforced by a smart contract on Stellar, how we work, and where the project is today.',
  },
  status: {
    path: '/status',
    title: 'Status: Is Oryne Pay working? | Oryne Pay',
    description: 'Live checks of the Oryne API, x402 facilitator, Stellar network, sign-in, faucet and card top-ups.',
  },
  security: {
    path: '/security',
    title: 'Security: How Oryne Pay keeps agent wallets safe | Oryne Pay',
    description:
      'Who can move money, how agent limits are enforced on Stellar, how keys and secrets are handled, and how to report a vulnerability.',
  },
  disclosure: {
    path: '/security/disclosure',
    title: 'Report a security problem | Oryne Pay',
    description: 'How to report a vulnerability in Oryne privately, what we do in return, what is in scope and the ground rules for testing.',
  },
  privacy: {
    path: '/privacy',
    title: 'Privacy policy | Oryne Pay',
    description: 'What Oryne collects, why, who else sees it, what is public on Stellar and the choices you have.',
  },
  terms: {
    path: '/terms',
    title: 'Terms of use | Oryne Pay',
    description: 'The terms for using the Oryne website, dashboard, API and packages while Oryne runs on Stellar testnet.',
  },
} satisfies Record<string, PageMeta & { path: string }>

/** Pages that exist but should not be indexed. */
export const privatePages = {
  dashboard: {
    title: 'Dashboard | Oryne Pay',
    description: 'Your agents, their mandates, approvals and every payment they make.',
    noindex: true,
  },
} satisfies Record<string, PageMeta>

/** Areas robots.txt asks crawlers to skip. */
export const disallowedPaths = ['/app', '/demo', '/dev']

/** Placeholder pages (lib/site.ts soonPages) render this. */
export const comingSoonMeta = (name: string): PageMeta => ({
  title: 'Coming soon | Oryne Pay',
  description: `${name} is under construction. More to come from Oryne.`,
  noindex: true,
})
