import { OryneAgent, PaymentRefusedError, type PaymentEvent } from '@oryne/agent'
import { fromBaseUnits, toBaseUnits } from '@oryne/core'
import { SERVICES, type Service } from './careerkit.ts'
import type { Llm, Message, Tool } from './llm.ts'
import type { Job } from './sources.ts'

/**
 * The job-hunt agent. It pays CareerKit from its Oryne wallet, inside its mandate.
 *
 * Three layers keep the spending in check:
 *   1. the model only gets tools for the services the user allowed;
 *   2. before signing, the SDK refuses anything but those services, at their list price;
 *   3. the wallet contract on Stellar refuses anything outside the mandate, whatever
 *      the first two do. That's the one nothing can get past.
 */

export const EXPLORER = 'https://stellar.expert/explorer/testnet/tx/'

export type HuntRequest = {
  cv: string
  role: string
  location: string
  boards: string[]
  services: string[]
  maxLetters: number
}

export type Emit = (type: string, data?: Record<string, unknown>) => void

export class Cancelled extends Error {}

type Result = Record<string, unknown> & { error?: string }

export type HuntOptions = {
  request: HuntRequest
  agentSecret: string
  apiUrl: string
  careerkitUrl: string
  careerkitAddress: string
  llm: Llm
  emit: Emit
  onApproval?: (payload: Record<string, unknown>) => void
  isCancelled: () => boolean
}

export function createHunt(options: HuntOptions) {
  const { request, emit, llm, careerkitUrl } = options
  const allowed = request.services.filter((s): s is Service => s in SERVICES)
  const jobs = new Map<string, Job>()
  const scores = new Map<string, Record<string, unknown>>()
  const letters = new Map<string, string>()
  const payments: { amount: string; what: string; tx?: string }[] = []
  let spent = 0n
  const allowedUrls = new Set(allowed.map((s) => `${careerkitUrl}${SERVICES[s].path}`))

  // What the payment in flight is for, as CareerKit describes it.
  const current = { what: '' }
  const onPayment = (event: PaymentEvent) => {
    if (event.type === 'paying') {
      emit('paying', { amount: event.amount, what: event.requirements.description ?? event.requirements.resource })
    } else if (event.type === 'paid') {
      const tx = event.settlement.transaction
      spent += toBaseUnits(event.amount)
      payments.push({ amount: event.amount, what: current.what, tx })
      emit('paid', { amount: event.amount, what: current.what, tx, explorer: tx ? `${EXPLORER}${tx}` : null, spent: fromBaseUnits(spent) })
    } else {
      emit('refused', { amount: event.amount, what: current.what, reason: event.reason, by: event.source })
    }
  }
  const agent = new OryneAgent({
    secret: options.agentSecret,
    apiUrl: options.apiUrl,
    payees: [options.careerkitAddress],
    // Last check before signing: only the services the user allowed.
    beforePay: (check) => {
      current.what = check.requirements.description ?? check.requirements.resource
      return allowedUrls.has(check.url.split('?')[0]) || "You didn't allow this service"
    },
    onPayment,
  })

  const check = () => {
    if (options.isCancelled()) throw new Cancelled()
  }

  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

  // ------------------------------------------------------------ payments

  async function fetchService(service: Service, query?: Record<string, string>, body?: unknown) {
    const info = SERVICES[service]
    const url = `${careerkitUrl}${info.path}${query ? `?${new URLSearchParams(query)}` : ''}`
    return agent.fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      maxPrice: info.price,
      signal: AbortSignal.timeout(120_000),
    })
  }

  async function read(response: Response): Promise<Result> {
    if (!response.ok) return { error: `CareerKit answered ${response.status}: ${(await response.text()).slice(0, 200)}` }
    return (await response.json()) as Result
  }

  /** Pays for one CareerKit call. Over the mandate, it asks the owner and waits. */
  async function buy(service: Service, input: { query?: Record<string, string>; body?: unknown; why?: string }): Promise<Result> {
    check()
    if (!allowed.includes(service)) return { error: `You didn't allow the ${SERVICES[service].name} service.` }
    try {
      return await read(await fetchService(service, input.query, input.body))
    } catch (error) {
      if (!(error instanceof PaymentRefusedError)) throw error
      if (error.source !== 'wallet') return { error: `Not paid: ${error.reason}` }
      if (error.reason.includes('Budget') && service !== 'application_pack') {
        return { error: "The wallet refused: the agent's budget is used up. Stop buying and report back." }
      }
      return askOwner(service, input, error, input.why ?? '')
    }
  }

  async function askOwner(service: Service, input: { query?: Record<string, string>; body?: unknown }, refused: PaymentRefusedError, why: string) {
    const info = SERVICES[service]
    const approval = await agent.requestApproval({
      payTo: refused.requirements.payTo,
      amount: info.price,
      description: (why ? `${info.name}: ${why}` : info.name).slice(0, 200),
      resource: refused.requirements.resource,
      reason: refused.reason,
    })
    const payload = { id: approval.id, amount: info.price, what: info.name, why, reason: refused.reason }
    emit('approval_needed', payload)
    options.onApproval?.(payload)
    const decided = await waitFor(approval.id)
    emit('approval_decided', { id: approval.id, status: decided })
    if (decided !== 'approved') return { error: `The owner didn't approve it (${decided}). Don't ask again; finish with what you have.` }
    return read(await fetchService(service, input.query, input.body))
  }

  async function waitFor(id: string, timeoutMs = 600_000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      check()
      const { status } = await agent.approval(id)
      if (status !== 'pending') return status
      for (let i = 0; i < 6; i++) {
        check()
        await sleep(500)
      }
    }
    return 'expired'
  }

  // ------------------------------------------------------------ what the agent can do

  async function searchJobs(query: string, location = '') {
    const result = await buy('search', {
      query: { q: query, location: location || request.location, boards: request.boards.join(',') },
    })
    if (result.error) return JSON.stringify(result)
    const found = (result.jobs ?? []) as Job[]
    const fresh = found.filter((job) => !jobs.has(job.id))
    for (const job of found) jobs.set(job.id, job)
    emit('jobs', { query, boards: result.boards, jobs: fresh })
    return JSON.stringify({
      found: found.length,
      jobs: found.slice(0, 15).map((job) => ({
        id: job.id,
        title: job.title,
        company: job.company,
        location: job.location,
        salary: job.salary,
        posted: job.posted,
        source: job.source,
        summary: job.description.slice(0, 280),
      })),
    })
  }

  const jobBody = (id: string) => {
    const job = jobs.get(id)
    if (!job) return undefined
    return { cv: request.cv, job: { title: job.title, company: job.company, description: job.description, tags: job.tags, url: job.url } }
  }

  async function scoreJob(id: string) {
    const body = jobBody(id)
    if (!body) return JSON.stringify({ error: `No job ${id}: use an id from search_jobs` })
    if (scores.has(id)) return JSON.stringify(scores.get(id))
    const result = await buy('match', { body })
    if (result.error) return JSON.stringify(result)
    scores.set(id, result)
    emit('score', { job_id: id, ...result })
    return JSON.stringify({ score: result.score, verdict: result.verdict, strengths: result.strengths, gaps: result.gaps })
  }

  async function writeCoverLetter(id: string) {
    const body = jobBody(id)
    if (!body) return JSON.stringify({ error: `No job ${id}` })
    if (letters.size >= request.maxLetters) return JSON.stringify({ error: `The user asked for at most ${request.maxLetters} cover letters.` })
    const result = await buy('cover_letter', { body })
    if (result.error) return JSON.stringify(result)
    const letter = String(result.letter ?? '')
    letters.set(id, letter)
    emit('letter', { job_id: id, letter, method: result.method })
    return JSON.stringify({ ok: true, words: letter.split(/\s+/).length })
  }

  async function buyApplicationPack(id: string, why: string) {
    const body = jobBody(id)
    if (!body) return JSON.stringify({ error: `No job ${id}` })
    const result = await buy('application_pack', { body, why })
    if (result.error) return JSON.stringify(result)
    emit('pack', { job_id: id, ...result })
    return JSON.stringify({ ok: true, sections: Object.keys(result).filter((k) => !['job', 'company', 'method'].includes(k)) })
  }

  async function walletStatus() {
    const me = await agent.me(true)
    return JSON.stringify({
      per_payment_limit: me.agent.perTx,
      budget: me.agent.budget,
      budget_left: me.agent.remaining,
      spent_this_run: fromBaseUnits(spent),
    })
  }

  // ------------------------------------------------------------ running it

  function tools(): Tool[] {
    const tool = (name: string, description: string, properties: object, required: string[]): Tool => ({
      type: 'function',
      function: { name, description, parameters: { type: 'object', properties, required } },
    })
    const jobId = { job_id: { type: 'string', description: 'A job id from search_jobs' } }
    const list = [tool('wallet_status', "The agent's spending limits and what's left of its budget. Free.", {}, [])]
    if (allowed.includes('search')) {
      list.push(
        tool(
          'search_jobs',
          `Search job boards. Costs ${SERVICES.search.price} USDC per search. Use short queries (a job title).`,
          { query: { type: 'string' }, location: { type: 'string', description: 'Optional' } },
          ['query'],
        ),
      )
    }
    if (allowed.includes('match')) list.push(tool('score_job', `Score the user's CV against one job. Costs ${SERVICES.match.price} USDC.`, jobId, ['job_id']))
    if (allowed.includes('cover_letter')) {
      list.push(tool('write_cover_letter', `Write a cover letter for one job. Costs ${SERVICES.cover_letter.price} USDC.`, jobId, ['job_id']))
    }
    if (allowed.includes('application_pack')) {
      list.push(
        tool(
          'buy_application_pack',
          `Buy the full application pack for the single best match. Costs ${SERVICES.application_pack.price} USDC, ` +
            'which is likely over your per-payment limit: the owner will be asked to approve it. Buy at most one.',
          { ...jobId, why: { type: 'string', description: 'One sentence for the owner: why this job' } },
          ['job_id', 'why'],
        ),
      )
    }
    return list
  }

  async function runModel() {
    const services = allowed.map((s) => `${SERVICES[s].name} (${SERVICES[s].price} USDC)`).join(', ')
    const messages: Message[] = [
      {
        role: 'system',
        content:
          "You are a job-hunting agent with your own wallet. You pay for each service you use, in USDC, so spend like it's the user's money: it is. " +
          `Services you may buy: ${services}.\n` +
          'Plan: 1) search once or twice with short job-title queries; 2) pick the up to 6 most promising jobs from the results ' +
          '(title, location and seniority fit the user) and score each; 3) write cover letters for the best matches scoring 60 or more ' +
          `(at most ${request.maxLetters}); 4) if the application pack is available and the best match scores 70 or more, buy one for it, ` +
          "explaining why in one sentence. If a payment is refused or declined, don't retry it. " +
          'Finish with a short message to the user: the best jobs with their scores and why, what you bought and what it cost in total. ' +
          'No markdown tables.',
      },
      {
        role: 'user',
        content: `I'm looking for: ${request.role}${request.location ? ` (location: ${request.location})` : ''}\n\nMy CV:\n${request.cv.slice(0, 8000)}`,
      },
    ]
    const handlers: Record<string, (args: Record<string, string>) => Promise<string>> = {
      search_jobs: (a) => searchJobs(a.query || request.role, a.location || ''),
      score_job: (a) => scoreJob(a.job_id || ''),
      write_cover_letter: (a) => writeCoverLetter(a.job_id || ''),
      buy_application_pack: (a) => buyApplicationPack(a.job_id || '', a.why || ''),
      wallet_status: () => walletStatus(),
    }
    const available = tools()
    for (let step = 0; step < 30; step++) {
      check()
      const message = await llm.chat(messages, { tools: available })
      const calls = message.tool_calls ?? []
      messages.push({ role: 'assistant', content: message.content ?? null, ...(calls.length ? { tool_calls: calls } : {}) })
      if (message.content && calls.length) emit('thinking', { text: message.content })
      if (!calls.length) return (message.content ?? '').trim()
      for (const call of calls) {
        let args: Record<string, string> = {}
        try {
          args = JSON.parse(call.function.arguments || '{}')
        } catch {
          // A malformed call gets its defaults.
        }
        emit('tool', { name: call.function.name, args })
        const handler = handlers[call.function.name]
        const output = handler ? await handler(args) : JSON.stringify({ error: `No tool ${call.function.name}` })
        messages.push({ role: 'tool', tool_call_id: call.id, content: output })
      }
    }
    return 'I stopped after 30 steps.'
  }

  /** Without a model: the same steps, in a fixed order. */
  async function runPlan() {
    if (!allowed.includes('search')) return "Job search isn't allowed, so there's nothing to look at."
    emit('tool', { name: 'search_jobs', args: { query: request.role } })
    const found = JSON.parse(await searchJobs(request.role)) as { error?: string; jobs: { id: string }[] }
    if (found.error) return found.error
    const ids = found.jobs.slice(0, 6).map((job) => job.id)
    if (allowed.includes('match')) {
      for (const id of ids) {
        emit('tool', { name: 'score_job', args: { job_id: id } })
        if (JSON.parse(await scoreJob(id)).error) break
      }
    }
    const scoreOf = (id: string) => Number(scores.get(id)?.score ?? 0)
    const ranked = [...ids].sort((a, b) => scoreOf(b) - scoreOf(a))
    if (allowed.includes('cover_letter')) {
      for (const id of ranked.slice(0, request.maxLetters)) {
        emit('tool', { name: 'write_cover_letter', args: { job_id: id } })
        if (JSON.parse(await writeCoverLetter(id)).error) break
      }
    }
    if (allowed.includes('application_pack') && ranked.length) {
      const best = jobs.get(ranked[0])!
      emit('tool', { name: 'buy_application_pack', args: { job_id: ranked[0] } })
      await buyApplicationPack(ranked[0], `Best match: ${best.title} at ${best.company}`)
    }
    const lines = [`I looked at ${jobs.size} jobs and spent ${fromBaseUnits(spent)} USDC.`]
    for (const id of ranked.slice(0, 3)) {
      const job = jobs.get(id)!
      const score = scores.get(id)
      lines.push(`• ${job.title} at ${job.company}: ${score?.score ?? '?'}/100, ${score?.verdict ?? ''}`)
    }
    return lines.join('\n')
  }

  return {
    async run() {
      let summary: string
      try {
        if (llm.enabled) summary = await runModel()
        else {
          emit('note', { text: 'No model key is set, so the agent follows a fixed plan and CareerKit uses keyword matching and templates.' })
          summary = await runPlan()
        }
      } catch (error) {
        if (!(error instanceof Cancelled)) throw error
        summary = 'Stopped.'
      }
      emit('done', {
        summary,
        spent: fromBaseUnits(spent),
        payments,
        scores: Object.fromEntries(scores),
        letters: Object.fromEntries(letters),
      })
    },
  }
}
