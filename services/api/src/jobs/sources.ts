import { createHash } from 'node:crypto'

/**
 * Real job listings from free public job boards. Each board asks to be credited
 * and linked to, so every job keeps its source and its original URL, and
 * applying always goes to that URL. CareerKit charges for the work it does on
 * listings (searching four boards at once, cleaning, ranking and matching), not
 * for the listings themselves.
 */

export type Job = {
  id: string
  title: string
  company: string
  location: string
  url: string
  source: string
  source_url: string
  posted: string
  salary: string
  tags: string[]
  description: string
}

export const SOURCES = {
  remotive: { name: 'Remotive', home: 'https://remotive.com', about: 'Remote jobs, worldwide' },
  jobicy: { name: 'Jobicy', home: 'https://jobicy.com', about: 'Remote jobs, worldwide' },
  remoteok: { name: 'Remote OK', home: 'https://remoteok.com', about: 'Remote jobs, tech-heavy' },
  arbeitnow: { name: 'Arbeitnow', home: 'https://www.arbeitnow.com', about: 'Jobs in Europe, many in Germany' },
} as const

export type Board = keyof typeof SOURCES
export const BOARDS = Object.keys(SOURCES) as Board[]

const UA = 'OryneJobAgent/0.1 (+https://pay.oryne.org)'
type Raw = Record<string, any>

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', bull: '•' }

export function unescapeHtml(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : whole
    }
    return ENTITIES[code.toLowerCase()] ?? whole
  })
}

/** HTML to plain text, trimmed. */
function plain(raw: unknown, limit = 4000) {
  let text = String(raw ?? '').replace(/<(br|\/p|\/li|\/h\d)[^>]*>/gi, '\n')
  text = unescapeHtml(text.replace(/<[^>]+>/g, ' '))
  text = text.replace(/[ \t\r\f\v]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim()
  return text.slice(0, limit)
}

const id = (source: string, key: string) => `${source}-${createHash('sha1').update(key).digest('hex').slice(0, 10)}`
const str = (value: unknown) => (typeof value === 'string' ? value : '')
const tags = (value: unknown) => (Array.isArray(value) ? value.map(String).slice(0, 8) : [])
const thousands = (n: number) => n.toLocaleString('en-US')
const words = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean)
const matches = (haystack: string, wanted: string[]) => wanted.every((w) => haystack.includes(w))

async function getJson(url: string, headers: Record<string, string> = {}) {
  const response = await fetch(url, { headers: { 'user-agent': UA, ...headers }, signal: AbortSignal.timeout(20_000) })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json() as Promise<Raw>
}

async function remotive(query: string): Promise<Job[]> {
  const data = await getJson(`https://remotive.com/api/remote-jobs?${new URLSearchParams({ search: query, limit: '30' })}`)
  return ((data.jobs ?? []) as Raw[]).map((j) => ({
    id: id('remotive', String(j.id)),
    title: str(j.title),
    company: str(j.company_name),
    location: str(j.candidate_required_location) || 'Remote',
    url: str(j.url),
    source: 'Remotive',
    source_url: 'https://remotive.com',
    posted: str(j.publication_date).slice(0, 10),
    salary: str(j.salary),
    tags: tags(j.tags),
    description: plain(j.description),
  }))
}

async function jobicy(query: string): Promise<Job[]> {
  const data = await getJson(`https://jobicy.com/api/v2/remote-jobs?${new URLSearchParams({ count: '30', tag: query })}`)
  return ((data.jobs ?? []) as Raw[]).map((j) => ({
    id: id('jobicy', String(j.id)),
    title: unescapeHtml(str(j.jobTitle)),
    company: str(j.companyName),
    location: str(j.jobGeo) || 'Remote',
    url: str(j.url),
    source: 'Jobicy',
    source_url: 'https://jobicy.com',
    posted: str(j.pubDate).slice(0, 10),
    salary:
      j.salaryMin && j.salaryMax
        ? `${str(j.salaryCurrency)} ${thousands(j.salaryMin)}–${thousands(j.salaryMax)} ${str(j.salaryPeriod)}`.trim()
        : '',
    tags: tags(j.jobIndustry),
    description: plain(j.jobDescription),
  }))
}

async function remoteok(query: string): Promise<Job[]> {
  const data = (await getJson('https://remoteok.com/api', { 'user-agent': `Mozilla/5.0 ${UA}` })) as unknown as Raw[]
  const wanted = words(query)
  // The first entry is the API's legal notice.
  return data
    .slice(1)
    .filter((j) => matches([str(j.position), tags(j.tags).join(' '), str(j.description)].join(' ').toLowerCase(), wanted))
    .slice(0, 30)
    .map((j) => ({
      id: id('remoteok', String(j.id)),
      title: str(j.position),
      company: str(j.company),
      location: str(j.location) || 'Remote',
      url: str(j.url),
      source: 'Remote OK',
      source_url: 'https://remoteok.com',
      posted: str(j.date).slice(0, 10),
      salary: j.salary_min && j.salary_max ? `$${thousands(j.salary_min)}–$${thousands(j.salary_max)}` : '',
      tags: tags(j.tags),
      description: plain(j.description),
    }))
}

async function arbeitnow(query: string): Promise<Job[]> {
  const wanted = words(query)
  const pages = await Promise.all([1, 2, 3].map((page) => getJson(`https://www.arbeitnow.com/api/job-board-api?page=${page}`)))
  return pages
    .flatMap((data) => (data.data ?? []) as Raw[])
    .filter((j) => matches([str(j.title), tags(j.tags).join(' '), str(j.description)].join(' ').toLowerCase(), wanted))
    .slice(0, 30)
    .map((j) => ({
      id: id('arbeitnow', str(j.slug)),
      title: str(j.title),
      company: str(j.company_name),
      location: (j.remote ? 'Remote · ' : '') + str(j.location),
      url: str(j.url),
      source: 'Arbeitnow',
      source_url: 'https://www.arbeitnow.com',
      posted: '',
      salary: '',
      tags: tags(j.tags),
      description: plain(j.description),
    }))
}

const FETCHERS: Record<Board, (query: string) => Promise<Job[]>> = { remotive, jobicy, remoteok, arbeitnow }

/** Searches the chosen boards at once. Returns the jobs, best first, and each board's outcome. */
export async function search(query: string, boards: string[], location = '', limit = 25) {
  let chosen = boards.filter((b): b is Board => b in FETCHERS)
  if (!chosen.length) chosen = BOARDS
  const outcome: Record<string, string> = {}
  const found: Job[] = []
  await Promise.all(
    chosen.map(async (name) => {
      try {
        const jobs = await FETCHERS[name](query)
        outcome[name] = `${jobs.length} jobs`
        found.push(...jobs)
      } catch (error) {
        // One board being down shouldn't fail the search.
        outcome[name] = `unavailable (${(error as Error).name || 'error'})`
      }
    }),
  )

  const terms = words(query).filter((w) => w.length > 1)
  const place = location.toLowerCase().trim()
  const rank = (job: Job) => {
    const title = job.title.toLowerCase()
    const body = job.description.toLowerCase()
    const where = job.location.toLowerCase()
    let score = terms.reduce((n, w) => n + (title.includes(w) ? 3 : 0) + (body.includes(w) ? 1 : 0), 0)
    if (place && (where.includes(place) || where.includes('worldwide') || where.includes('anywhere'))) score += 2
    return score + (job.salary ? 0.5 : 0)
  }

  const unique = new Map<string, Job>()
  for (const job of found) {
    const key = `${job.title.toLowerCase().trim()}|${job.company.toLowerCase().trim()}`
    if (!unique.has(key)) unique.set(key, job)
  }
  // Some boards return their latest jobs whatever the query: keep only ones that mention it.
  const relevant = terms.length ? [...unique.values()].filter((job) => rank(job) >= 1) : [...unique.values()]
  const ranked = relevant.map((job) => ({ job, score: rank(job) })).sort((a, b) => b.score - a.score).map((r) => r.job)
  for (const job of ranked) {
    if (job.location.length > 60) {
      const cut = job.location.slice(0, 57)
      job.location = `${cut.includes(',') ? cut.slice(0, cut.lastIndexOf(',')) : cut}, …`
    }
  }
  return { jobs: ranked.slice(0, limit), boards: outcome }
}
