import { EMAIL, socials } from './social'

/** The documentation lives on its own site. */
export const DOCS_URL = 'https://docs.oryne.org'

/** The community has its own site too. */
export const COMMUNITY_URL = 'https://community.oryne.org'

type FooterLink = { label: string; to?: string; href?: string }

/** One entry in a dropdown. External links open in a new tab. */
export type NavEntry = { label: string; text?: string; to?: string; href?: string }

/**
 * Top navigation: groups that open a dropdown, and plain links. Every page is
 * reachable from here. The dashboard and the developer console are reached
 * through "Sign in" (Navigation.tsx), which asks which one.
 */
export const navItems: Array<{ label: string; to?: string; menu?: NavEntry[] }> = [
  {
    label: 'Product',
    menu: [
      { label: 'Overview', text: 'The wallet, the mandate and the tools around it', to: '/product' },
      { label: 'How it works', text: 'One payment, step by step', to: '/how-it-works' },
      { label: 'Security', text: 'Who can move money, and what we can’t', to: '/security' },
      { label: 'Status', text: 'Live checks of the API and network', to: '/status' },
    ],
  },
  {
    label: 'Developers',
    menu: [
      { label: 'Documentation', text: 'Guides, SDKs and the API reference', href: DOCS_URL },
      { label: 'Developer console', text: 'API keys, logs and webhooks', to: '/app/developers' },
      { label: 'GitHub', text: 'Open source: contract, SDKs and tools', href: 'https://github.com/m2moryne/Oryne' },
      { label: 'Community', text: 'Ask questions and show what you built', href: COMMUNITY_URL },
      { label: 'npm packages', text: '@oryne/agent, merchant, mcp and core', href: 'https://www.npmjs.com/org/oryne' },
    ],
  },
  { label: 'Pricing', to: '/pricing' },
  {
    label: 'Company',
    menu: [
      { label: 'About', text: 'Why we are building this', to: '/about' },
      { label: 'Vision', text: 'An economy where software can pay', to: '/vision' },
      { label: 'Partners', text: 'Build with us', to: '/partners' },
      { label: 'Contact', text: 'Write to the team', to: '/contact' },
    ],
  },
]

/** Footer link columns. `to` is an internal route, `href` an external link. */
export const footerGroups: Array<{ title: string; links: FooterLink[] }> = [
  {
    title: 'Product',
    links: [
      { label: 'Overview', to: '/product' },
      { label: 'How it works', to: '/how-it-works' },
      { label: 'Dashboard', to: '/app' },
      { label: 'Developers', to: '/app/developers' },
      { label: 'Documentation', href: DOCS_URL },
      { label: 'Community', href: COMMUNITY_URL },
      { label: 'Pricing', to: '/pricing' },
      { label: 'Status', to: '/status' },
    ],
  },
  {
    title: 'Company',
    links: [
      { label: 'Oryne (company)', href: 'https://oryne.org' },
      { label: 'About', to: '/about' },
      { label: 'Partners', to: '/partners' },
      { label: 'Vision', to: '/vision' },
      { label: 'Security', to: '/security' },
      { label: 'Report a vulnerability', to: '/security/disclosure' },
    ],
  },
  {
    title: 'Open source',
    links: [
      { label: 'GitHub', href: 'https://github.com/m2moryne/Oryne' },
      { label: 'npm packages', href: 'https://www.npmjs.com/org/oryne' },
      { label: 'Python package', href: 'https://pypi.org/project/oryne/' },
    ],
  },
  {
    title: 'Connect',
    links: [
      { label: 'Contact', to: '/contact' },
      { label: EMAIL, href: `mailto:${EMAIL}` },
    ],
  },
]

export const legalLinks: FooterLink[] = [
  { label: 'Privacy Policy', to: '/privacy' },
  { label: 'Terms', to: '/terms' },
]

/**
 * Pages that are linked but not built yet. Each one renders the coming-soon
 * page. To launch one, remove it here and add a real <Route> in App.tsx.
 */
export const soonPages: Array<{ path: string; name: string }> = [
  ...socials
    .filter((social) => !social.href)
    .map((social) => ({ path: social.soonPath, name: `Oryne on ${social.label}` })),
]
