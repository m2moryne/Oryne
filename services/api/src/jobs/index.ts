import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { streamSSE } from 'hono/streaming'
import type { Config } from '../config.ts'
import { careerKit, SERVICE_IDS, SERVICES } from './careerkit.ts'
import { createLlm } from './llm.ts'
import { createOwner } from './owner.ts'
import { createRuns } from './runs.ts'
import { SOURCES } from './sources.ts'

/**
 * The job hunt: a working sample of Oryne, on testnet only. An agent with its
 * own wallet finds jobs, scores them against a CV and writes cover letters,
 * paying CareerKit (a paid API, also here) per call in USDC, inside its mandate,
 * and asking the owner before anything bigger. The site is a separate static
 * app at https://jobhunt.oryne.org (github.com/m2moryne/oryne-job-hunt) that calls these routes.
 *
 *   GET  /v1/jobs/config                          what the site needs to draw the form
 *   POST /v1/jobs/runs                            start a hunt
 *   GET  /v1/jobs/runs/:id/events                 the hunt, live (server-sent events)
 *   POST /v1/jobs/runs/:id/approvals/:approvalId  approve or decline (demo wallet)
 *   POST /v1/jobs/runs/:id/cancel
 *   /v1/jobs/careerkit/*                          CareerKit, paid per call (x402)
 */
export function createJobs(config: Config) {
  const jobs = config.jobs
  if (!jobs || config.network.name !== 'testnet') return undefined

  const careerkitUrl = `${config.publicUrl}/v1/jobs/careerkit`
  const llm = createLlm(config.deepseekApiKey, config.deepseekModel)
  const runs = createRuns({
    apiUrl: config.publicUrl,
    careerkitUrl,
    careerkitAddress: jobs.careerkitAddress,
    llm,
    owner: jobs.ownerSecret && jobs.wallet ? createOwner(config.publicUrl, jobs.ownerSecret, jobs.wallet) : undefined,
  })

  const app = new Hono()
  const ip = (header: string | undefined) => header?.split(',')[0]?.trim() || 'unknown'

  app.route('/careerkit', careerKit({ payTo: jobs.careerkitAddress, facilitator: `${config.publicUrl}/v1/x402`, baseUrl: careerkitUrl, llm }))

  app.get('/config', (c) =>
    c.json({
      services: SERVICE_IDS.map((id) => ({ id, ...SERVICES[id] })),
      boards: Object.entries(SOURCES).map(([id, board]) => ({ id, ...board })),
      demoReady: runs.demoReady,
      demoWallet: jobs.wallet ?? null,
      careerkit: careerkitUrl,
      careerkitAddress: jobs.careerkitAddress,
      model: llm.model,
      dashboard: `${config.webUrl}/app`,
    }),
  )

  app.post('/runs', async (c) => {
    const form = await c.req.json().catch(() => null)
    if (!form || typeof form !== 'object') throw new HTTPException(400, { message: 'Send the form as JSON' })
    const run = runs.start(form as Record<string, unknown>, ip(c.req.header('x-forwarded-for')))
    return c.json({ id: run.id, mode: run.mode })
  })

  app.get('/runs/:id/events', (c) => {
    const run = runs.get(c.req.param('id'))
    // A reconnecting browser says where it got to; carry on from there.
    const resume = Number(c.req.header('last-event-id') ?? c.req.query('after') ?? -1) + 1
    c.header('X-Accel-Buffering', 'no')
    c.header('Cache-Control', 'no-cache, no-transform')
    return streamSSE(c, async (sse) => {
      let gone = false
      sse.onAbort(() => {
        gone = true
      })
      let seen = Number.isFinite(resume) && resume > 0 ? resume : 0
      while (!gone) {
        const fresh = await run.wait(seen)
        for (const event of fresh) await sse.writeSSE({ id: String(event.i), data: JSON.stringify(event) })
        seen += fresh.length
        if (run.done && seen >= run.events.length) return
        if (!fresh.length) await sse.write(': keep-alive\n\n')
      }
    })
  })

  app.post('/runs/:id/approvals/:approvalId', async (c) => {
    const { approve } = ((await c.req.json().catch(() => ({}))) ?? {}) as { approve?: unknown }
    return c.json(await runs.decide(c.req.param('id'), c.req.param('approvalId'), approve === true))
  })

  app.post('/runs/:id/cancel', (c) => {
    runs.cancel(c.req.param('id'))
    return c.json({ ok: true })
  })

  return app
}
