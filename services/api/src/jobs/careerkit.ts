import { paywall } from '@oryne/merchant'
import { Hono, type Context, type Next } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { LLMError, type Llm } from './llm.ts'
import { search, SOURCES } from './sources.ts'

/**
 * CareerKit: a paid API for job hunting, run by Oryne as a working sample.
 * Agents pay per call in USDC on Stellar (x402); any x402 client can pay it,
 * and the job agent pays it from an Oryne wallet. Requests are checked first,
 * then the payment is settled, then the work is done.
 */

export const SERVICES = {
  search: {
    name: 'Job search',
    price: '0.05',
    path: '/jobs',
    about: 'Searches the job boards you pick at once, removes duplicates and ranks the results',
  },
  match: {
    name: 'Fit score',
    price: '0.02',
    path: '/match',
    about: 'Scores your CV against one job: fit out of 100, strengths, gaps, missing keywords',
  },
  cover_letter: {
    name: 'Cover letter',
    price: '0.25',
    path: '/cover-letter',
    about: "A cover letter for one job, written only from what's in your CV",
  },
  application_pack: {
    name: 'Application pack',
    price: '5',
    path: '/application-pack',
    about: 'For your best match: CV rewritten for the job, cover letter, likely interview questions and how to answer',
  },
} as const

export type Service = keyof typeof SERVICES
export const SERVICE_IDS = Object.keys(SERVICES) as Service[]

export type JobIn = { title: string; company: string; description: string; tags: string[]; url: string }
type CvJob = { cv: string; job: JobIn }

const text = (value: unknown, name: string, max: number, min = 0) => {
  const s = typeof value === 'string' ? value : value == null ? '' : null
  if (s === null || s.length > max || s.trim().length < min) {
    throw new HTTPException(422, { message: min ? `${name} must be ${min} to ${max} characters` : `${name} must be text, at most ${max} characters` })
  }
  return s
}

/** Checks the CV and job before anything is charged. */
async function cvJob(c: Context, next: Next) {
  const raw = (await c.req.json().catch(() => null)) as { cv?: unknown; job?: Record<string, unknown> } | null
  if (!raw || typeof raw.job !== 'object' || !raw.job) throw new HTTPException(422, { message: 'Send { cv, job }' })
  const tags = raw.job.tags ?? []
  if (!Array.isArray(tags) || tags.length > 20) throw new HTTPException(422, { message: 'job.tags: at most 20' })
  const input: CvJob = {
    cv: text(raw.cv, 'cv', 15000, 50),
    job: {
      title: text(raw.job.title, 'job.title', 300, 1),
      company: text(raw.job.company, 'job.company', 200),
      description: text(raw.job.description, 'job.description', 6000),
      tags: tags.map((t) => String(t).slice(0, 60)),
      url: text(raw.job.url, 'job.url', 500),
    },
  }
  c.set('input' as never, input as never)
  await next()
}
const inputOf = (c: Context) => c.get('input' as never) as CvJob

// ---------------------------------------------------------------- matching without a model

/** Skills and tools that recur in job ads, across fields. A keyword match is how many the job asks for that the CV mentions. */
const SKILLS = new Set(
  `python java javascript typescript go golang rust ruby php kotlin swift c++ c# scala r sql nosql
react vue angular next.js node node.js django flask fastapi spring rails laravel .net graphql rest api apis
postgresql postgres mysql mongodb redis kafka rabbitmq celery elasticsearch airflow spark hadoop dbt snowflake
aws gcp azure docker kubernetes terraform ansible linux ci/cd jenkins github gitlab devops sre microservices
machine-learning ml ai llm nlp pytorch tensorflow pandas numpy tableau powerbi excel analytics statistics
security cybersecurity soc siem networking cloud backend frontend full-stack fullstack mobile android ios
figma ux ui design photoshop illustrator branding copywriting content seo sem marketing social-media
email-marketing crm hubspot salesforce sales b2b b2c saas negotiation account-management lead-generation
customer-support customer-service zendesk intercom helpdesk onboarding retention success
finance accounting bookkeeping payroll tax audit budgeting forecasting fintech payments compliance kyc aml
project-management agile scrum jira product roadmap stakeholder operations logistics supply-chain procurement
recruiting hr people training mentoring leadership management writing editing translation research
english french spanish german portuguese swahili arabic`.split(/\s+/),
)
const ALIASES: Record<string, string> = { postgres: 'postgresql', node: 'node.js', golang: 'go', fullstack: 'full-stack', apis: 'api' }

export function terms(input: string) {
  const lowered = input
    .toLowerCase()
    .replace(
      /(customer|social|email|account|lead|supply|machine|project) (support|service|media|marketing|management|generation|chain|learning)/g,
      '$1-$2',
    )
    .replaceAll('full stack', 'full-stack')
    .replaceAll('power bi', 'powerbi')
  const found = new Set<string>()
  for (const [word] of lowered.matchAll(/[a-z][a-z0-9+#./-]{0,30}/g)) {
    const bare = word.replace(/[.,]+$/, '')
    const term = ALIASES[bare] ?? bare
    if (SKILLS.has(term)) found.add(term)
  }
  return found
}

export function keywordMatch(cv: string, job: JobIn) {
  const wanted = terms(`${job.title} ${job.tags.join(' ')} ${job.description}`)
  const mine = terms(cv)
  const have = [...wanted].filter((w) => mine.has(w)).sort()
  const missing = [...wanted].filter((w) => !mine.has(w)).sort()
  const score = wanted.size ? Math.round((100 * have.length) / wanted.size) : 0
  return {
    score,
    verdict: score >= 60 ? 'Strong match' : score >= 35 ? 'Partial match' : 'Weak match',
    strengths: have.slice(0, 6).map((w) => `Your CV mentions ${w}`),
    gaps: missing.slice(0, 4).map((w) => `The job asks for ${w}`),
    missing_keywords: missing.slice(0, 8),
    method: 'keywords',
  }
}

const nameOf = (cv: string) => {
  const first = cv.split('\n').map((l) => l.trim()).find(Boolean) ?? ''
  return first.length > 0 && first.length <= 40 && !/\d/.test(first) ? first : ''
}

export function templateLetter(cv: string, job: JobIn) {
  const matched = keywordMatch(cv, job).strengths.slice(0, 3).map((s) => s.replace('Your CV mentions ', ''))
  const skills = matched.length ? matched.join(', ') : 'the skills in my CV'
  const company = job.company || 'your team'
  return (
    `Dear ${company} hiring team,\n\n` +
    `I'm applying for the ${job.title} role. My background in ${skills} lines up with what you describe, ` +
    `and I'd like to bring that experience to ${company}.\n\n` +
    "My CV, attached, gives the detail of what I've done and the results I've delivered. " +
    "I'd welcome the chance to talk about how I can help.\n\n" +
    `Kind regards,\n${nameOf(cv) || '[Your name]'}`
  )
}

const HONEST =
  'Write only from facts in the CV: never invent employers, titles, degrees, numbers or skills. ' +
  "If the CV lacks something the job wants, don't claim it."

const brief = ({ cv, job }: CvJob, cvChars = 8000) =>
  `JOB: ${job.title} at ${job.company}\nTags: ${job.tags.join(', ')}\n${job.description.slice(0, 4000)}\n\nCV:\n${cv.slice(0, cvChars)}`

// ---------------------------------------------------------------- the API

export function careerKit(options: { payTo: string; facilitator: string; baseUrl: string; llm: Llm }) {
  const { payTo, llm } = options
  const pay = paywall({ payTo, facilitator: options.facilitator })
  const app = new Hono()

  /** Free: what CareerKit sells, for how much, and who it's paid to. Agents read this first. */
  app.get('/', (c) =>
    c.json({
      name: 'CareerKit',
      about: 'Job hunting services for AI agents, paid per call in USDC on Stellar (x402). A working sample run by Oryne.',
      payTo,
      network: 'stellar-testnet',
      services: SERVICE_IDS.map((id) => ({ id, ...SERVICES[id], url: `${options.baseUrl}${SERVICES[id].path}` })),
      jobBoards: SOURCES,
    }),
  )

  const searchInput = async (c: Context, next: Next) => {
    const q = c.req.query('q')?.trim() ?? ''
    if (q.length < 2 || q.length > 100) throw new HTTPException(422, { message: 'q must be 2 to 100 characters' })
    if ((c.req.query('location') ?? '').length > 60) throw new HTTPException(422, { message: 'location: at most 60 characters' })
    if ((c.req.query('boards') ?? '').length > 100) throw new HTTPException(422, { message: 'boards: at most 100 characters' })
    await next()
  }

  app.get('/jobs', searchInput, pay(SERVICES.search.price, 'Job search across job boards'), async (c) => {
    const q = c.req.query('q')!.trim()
    const boards = (c.req.query('boards') || 'remotive,jobicy,remoteok,arbeitnow').split(',')
    const found = await search(q, boards, c.req.query('location') ?? '')
    return c.json({
      query: q,
      ...found,
      credit: 'Listings from Remotive, Jobicy, Remote OK and Arbeitnow. Apply on the original posting.',
    })
  })

  app.post('/match', cvJob, pay(SERVICES.match.price, 'Fit score for one job'), async (c) => {
    const input = inputOf(c)
    let result: Record<string, unknown> = keywordMatch(input.cv, input.job)
    if (llm.enabled) {
      try {
        const scored = await llm.json(
          'You are a strict, honest recruiter. Score how well this candidate fits this job, 0 to 100. ' +
            "Judge only from the CV; don't assume skills it doesn't show. Return keys: score (int), " +
            'verdict (short phrase), strengths (up to 4 short strings), gaps (up to 4 short strings), ' +
            'missing_keywords (up to 8 words from the job the CV should mention if true).',
          brief(input),
        )
        const score = Math.round(Number(scored.score))
        if (Number.isFinite(score)) result = { ...scored, score: Math.max(0, Math.min(100, score)), method: 'model' }
      } catch (error) {
        if (!(error instanceof LLMError)) throw error
      }
    }
    return c.json({ job: input.job.title, company: input.job.company, ...result })
  })

  app.post('/cover-letter', cvJob, pay(SERVICES.cover_letter.price, 'Cover letter for one job'), async (c) => {
    const input = inputOf(c)
    let letter = templateLetter(input.cv, input.job)
    let method = 'template'
    if (llm.enabled) {
      try {
        letter = await llm.text(
          'You write short, specific cover letters (under 230 words, plain text, no placeholders ' +
            "except the candidate's name if the CV has none). " +
            HONEST,
          brief(input),
        )
        method = 'model'
      } catch (error) {
        if (!(error instanceof LLMError)) throw error
      }
    }
    return c.json({ job: input.job.title, company: input.job.company, letter, method })
  })

  app.post('/application-pack', cvJob, pay(SERVICES.application_pack.price, 'Full application pack for one job'), async (c) => {
    const { cv, job } = inputOf(c)
    if (llm.enabled) {
      try {
        const pack = await llm.json(
          "You are a career coach preparing a candidate's application for one job. " +
            HONEST +
            ' Return keys: ' +
            'summary (a 3-sentence professional summary for the top of the CV, tailored to the job), ' +
            "bullets (5 CV bullet points rewritten from the CV's real experience to fit the job), " +
            'cover_letter (under 230 words), ' +
            'interview (5 objects with question and how_to_answer, drawing on the CV), ' +
            'keywords (up to 10 terms from the job to include where true).',
          brief({ cv, job }, 9000),
        )
        return c.json({ job: job.title, company: job.company, ...pack, method: 'model' })
      } catch (error) {
        if (!(error instanceof LLMError)) throw error
      }
    }
    const fit = keywordMatch(cv, job)
    const skills = fit.strengths.slice(0, 4).map((s) => s.replace('Your CV mentions ', ''))
    return c.json({
      job: job.title,
      company: job.company,
      summary: `Candidate for ${job.title} at ${job.company || 'the company'}, with experience in ${skills.join(', ') || 'the areas the role needs'}.`,
      bullets: fit.missing_keywords.slice(0, 5).map((w) => `Add a CV bullet that shows ${w}, if you have that experience`),
      cover_letter: templateLetter(cv, job),
      interview: [
        { question: `Why do you want to work at ${job.company || 'this company'}?`, how_to_answer: "Tie the company's mission to a real project of yours." },
        { question: `What makes you a fit for ${job.title}?`, how_to_answer: "Pick two results from your CV that match the job's top requirements." },
        { question: 'Tell me about a hard problem you solved.', how_to_answer: 'Situation, what you did, the result, with a number if you can.' },
      ],
      keywords: fit.missing_keywords,
      method: 'template',
    })
  })

  return app
}
