import { A, Bullets, ProsePage } from '../components/ProsePage'
import { usePageMeta } from '../hooks/usePageMeta'
import { publicPages } from '../lib/seo'
import { EMAIL } from '../lib/social'

const REPO = 'https://github.com/m2moryne/Oryne'

export default function Disclosure() {
  usePageMeta(publicPages.disclosure)
  return (
    <ProsePage
      title="Found a security problem? Tell us first."
      lede="Oryne moves money, so we take reports seriously, fix them quickly and credit the people who find them."
      updated="30 December 2026"
      sections={[
        {
          id: 'report',
          title: 'How to report',
          body: (
            <>
              <p>
                Please don’t open a public issue, post in the community or share it anywhere else first. Report it privately in
                either of these ways:
              </p>
              <Bullets
                items={[
                  <>
                    <A href={`${REPO}/security/advisories/new`}>GitHub private vulnerability reporting</A> on the Oryne repository.
                    Only the maintainers can see it.
                  </>,
                  <>
                    Email <A href={`mailto:${EMAIL}?subject=Security%20report`}>{EMAIL}</A> with “Security report” in the subject, and
                    we will arrange a private channel.
                  </>,
                ]}
              />
              <p>
                Say what you found, how to reproduce it (on testnet) and what someone could do with it. Screenshots, requests and a
                short proof of concept all help.
              </p>
            </>
          ),
        },
        {
          id: 'promise',
          title: 'What we do',
          body: (
            <Bullets
              items={[
                'We aim to reply within three working days, and keep you updated until it is fixed.',
                'When it is fixed we publish an advisory and credit you, unless you would rather stay anonymous.',
                'We won’t take action against good-faith research that follows the rules below.',
                'We do not run a paid bounty programme at the moment.',
              ]}
            />
          ),
        },
        {
          id: 'scope',
          title: 'What is in scope',
          body: (
            <Bullets
              items={[
                <>
                  <strong>The agent-wallet contract:</strong> any way to move funds outside an agent’s mandate, to get around the
                  payment check, or to act as the owner.
                </>,
                <>
                  <strong>The API:</strong> sign-in, sessions, the x402 facilitator, approvals, the community and admin routes.
                </>,
                <>
                  <strong>The SDKs and the MCP server:</strong> anything that leaks a key or signs more than it should.
                </>,
                <>
                  <strong>The website, dashboard, docs and community.</strong>
                </>,
              ]}
            />
          ),
        },
        {
          id: 'rules',
          title: 'Ground rules',
          body: (
            <Bullets
              items={[
                'Test only against your own accounts and testnet funds. Don’t touch mainnet funds.',
                'Don’t access, change or keep other people’s data, and don’t disrupt the service (no denial-of-service or spam testing).',
                'Give us reasonable time to fix the problem before you share it publicly.',
                'Don’t use social engineering against our team or our users.',
              ]}
            />
          ),
        },
        {
          id: 'status',
          title: 'Where we are today',
          body: (
            <p>
              The contract has not been independently audited yet. Mainnet is open by invitation, with small amounts, until it is.
              Read how the design keeps money safe on the <A href="/security">security page</A>.
            </p>
          ),
        },
      ]}
    />
  )
}
