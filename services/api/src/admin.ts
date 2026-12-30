import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { fromBaseUnits, networkId } from '@oryne/core'
import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { hashPassword, isPasswordHash, passwordProblem, verifyPassword } from './admin-auth.ts'
import type { Config } from './config.ts'
import { createControls, type Controls } from './controls.ts'
import { newId, now, type Db } from './db.ts'
import type { Chain } from './stellar.ts'

/**
 * The admin API behind the separate admin site: read-only views across every
 * account, plus deciding who may create a wallet while LIVE_ACCESS is invite.
 * It exists only when ADMIN_TOKEN is set; callers send it as a bearer token.
 * Failed attempts are limited per address so the token can't be guessed.
 */

const MIN_TOKEN = 32
const FAILURE_LIMIT = 10
const FAILURE_WINDOW = 15 * 60_000
const DAY = 86_400
const SESSION_TTL = 12 * 3600

const digest = (value: string) => createHash('sha256').update(value).digest()

export function adminApi(config: Config, db: Db, chain: Chain, controls: Controls = createControls(db)) {
  const token = config.adminToken
  const accounts = !!config.adminEmail
  if (!token && !accounts) return null
  if (token && token.length < MIN_TOKEN) throw new Error(`ADMIN_TOKEN must be at least ${MIN_TOKEN} characters`)
  if (config.adminPasswordHash && !isPasswordHash(config.adminPasswordHash)) throw new Error('ADMIN_PASSWORD_HASH is not a hash made by services/api/scripts/admin-password.ts')
  const expected = token ? digest(token) : null
  const failures = new Map<string, number[]>()
  const money = (units: string | number | bigint) => fromBaseUnits(BigInt(units), chain.network.decimals)
  const limitOf = (value: string | undefined, fallback = 100) => Math.min(Math.max(Number(value) || fallback, 1), 500)

  type Who = { email: string; role: 'superadmin' | 'admin'; mustChange: boolean }
  const admin = new Hono<{ Variables: { who: Who } }>()
  const sha = (value: string) => createHash('sha256').update(value).digest('hex')
  const emailFailures = new Map<string, number[]>()

  /** The first superadmin, from ADMIN_EMAIL and ADMIN_PASSWORD_HASH. Created once; later changes are made in the site. */
  const ready = (async () => {
    if (!config.adminEmail || !config.adminPasswordHash) return
    const existing = await db.prepare('select email from admins where email = ?').get(config.adminEmail)
    if (!existing) {
      await db
        .prepare("insert into admins (email, password_hash, role, must_change, created_at) values (?, ?, 'superadmin', 1, ?)")
        .run(config.adminEmail, config.adminPasswordHash, now())
    }
  })().catch((error) => console.error('Creating the first admin failed:', error))

  const tooMany = (map: Map<string, number[]>, key: string) => {
    const recent = (map.get(key) ?? []).filter((at) => at > Date.now() - FAILURE_WINDOW)
    map.set(key, recent)
    return recent.length >= FAILURE_LIMIT
  }
  const fail = (map: Map<string, number[]>, key: string) => map.set(key, [...(map.get(key) ?? []), Date.now()])

  admin.use('*', async (c, next) => {
    await ready
    const address = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
    if (tooMany(failures, address)) throw new HTTPException(429, { message: 'Too many failed attempts. Try again later.' })
    // Signing in has its own checks below.
    if (c.req.path.endsWith('/admin/login')) return next()
    const given = c.req.header('authorization')?.replace(/^Bearer\s+/i, '') ?? ''
    // The admin token, for scripts: compare digests, so the check takes the same time whatever was sent.
    if (expected && timingSafeEqual(digest(given), expected)) {
      failures.delete(address)
      c.set('who', { email: 'admin token', role: 'superadmin', mustChange: false })
      return next()
    }
    const session = given
      ? await db
          .prepare(
            `select s.email, s.expires_at, a.role, a.must_change from admin_sessions s
             join admins a on a.email = s.email where s.token_hash = ?`,
          )
          .get<{ email: string; expires_at: number; role: 'superadmin' | 'admin'; must_change: number }>(sha(given))
      : undefined
    if (!session || session.expires_at < now()) {
      fail(failures, address)
      throw new HTTPException(401, { message: 'Sign in again' })
    }
    failures.delete(address)
    const mustChange = Number(session.must_change) === 1
    // A first or reset password has to be replaced before anything else.
    if (mustChange && !/\/admin\/(me|password|logout)$/.test(c.req.path)) {
      throw new HTTPException(403, { message: 'Choose a new password first' })
    }
    c.set('who', { email: session.email, role: session.role, mustChange })
    await next()
  })

  admin.post('/login', async (c) => {
    const address = c.req.header('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
    const input = (await c.req.json().catch(() => ({}))) as { email?: unknown; password?: unknown }
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
    const password = typeof input.password === 'string' ? input.password : ''
    if (tooMany(emailFailures, email)) throw new HTTPException(429, { message: 'Too many failed attempts. Try again later.' })
    const row = email
      ? await db.prepare('select email, password_hash, role, must_change from admins where email = ?').get<{ email: string; password_hash: string; role: 'superadmin' | 'admin'; must_change: number }>(email)
      : undefined
    // Work is done for an unknown email too, so the answer takes the same time.
    const good = row ? await verifyPassword(password, row.password_hash) : (await verifyPassword(password, 'x'), false)
    if (!row || !good) {
      fail(failures, address)
      fail(emailFailures, email)
      throw new HTTPException(401, { message: 'Wrong email or password' })
    }
    failures.delete(address)
    emailFailures.delete(email)
    const sessionToken = randomBytes(32).toString('base64url')
    await db.prepare('delete from admin_sessions where expires_at < ?').run(now())
    await db.prepare('insert into admin_sessions (token_hash, email, expires_at) values (?, ?, ?)').run(sha(sessionToken), row.email, now() + SESSION_TTL)
    return c.json({ token: sessionToken, email: row.email, role: row.role, mustChange: Number(row.must_change) === 1 })
  })

  admin.post('/logout', async (c) => {
    const given = c.req.header('authorization')?.replace(/^Bearer\s+/i, '') ?? ''
    await db.prepare('delete from admin_sessions where token_hash = ?').run(sha(given))
    return c.json({ ok: true })
  })

  admin.get('/me', (c) => c.json(c.get('who')))

  /** Changing your own password ends your other sessions. */
  admin.post('/password', async (c) => {
    const who = c.get('who')
    if (who.email === 'admin token') throw new HTTPException(400, { message: 'The admin token has no password' })
    const input = (await c.req.json().catch(() => ({}))) as { current?: unknown; next?: unknown }
    const row = await db.prepare('select password_hash from admins where email = ?').get<{ password_hash: string }>(who.email)
    if (!row || typeof input.current !== 'string' || !(await verifyPassword(input.current, row.password_hash))) {
      throw new HTTPException(400, { message: 'Your current password is wrong' })
    }
    const problem = passwordProblem(input.next)
    if (problem) throw new HTTPException(400, { message: problem })
    if (input.next === input.current) throw new HTTPException(400, { message: 'Choose a different password' })
    await db.prepare('update admins set password_hash = ?, must_change = 0 where email = ?').run(await hashPassword(input.next as string), who.email)
    const given = c.req.header('authorization')?.replace(/^Bearer\s+/i, '') ?? ''
    await db.prepare('delete from admin_sessions where email = ? and token_hash != ?').run(who.email, sha(given))
    return c.json({ ok: true })
  })

  const superadminOnly = (who: Who) => {
    if (who.role !== 'superadmin') throw new HTTPException(403, { message: 'Only a superadmin can manage admins' })
  }

  admin.get('/admins', async (c) => {
    superadminOnly(c.get('who'))
    const rows = await db.prepare('select email, role, must_change, created_at from admins order by created_at').all<{ email: string; role: string; must_change: number; created_at: number }>()
    return c.json({ admins: rows.map((row) => ({ email: row.email, role: row.role, mustChange: Number(row.must_change) === 1, createdAt: row.created_at })) })
  })

  /** Adds an admin with a first password the person must replace when they sign in. */
  admin.post('/admins', async (c) => {
    superadminOnly(c.get('who'))
    const input = (await c.req.json().catch(() => ({}))) as { email?: unknown; password?: unknown; role?: unknown }
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HTTPException(400, { message: 'A valid email is needed' })
    const problem = passwordProblem(input.password)
    if (problem) throw new HTTPException(400, { message: problem })
    if (await db.prepare('select email from admins where email = ?').get(email)) throw new HTTPException(409, { message: 'That admin already exists' })
    await db
      .prepare('insert into admins (email, password_hash, role, must_change, created_at) values (?, ?, ?, 1, ?)')
      .run(email, await hashPassword(input.password as string), input.role === 'superadmin' ? 'superadmin' : 'admin', now())
    return c.json({ ok: true }, 201)
  })

  admin.post('/admins/remove', async (c) => {
    const who = c.get('who')
    superadminOnly(who)
    const input = (await c.req.json().catch(() => ({}))) as { email?: unknown }
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
    if (email === who.email) throw new HTTPException(400, { message: 'You can’t remove yourself' })
    const supers = await db.prepare("select count(*) as n from admins where role = 'superadmin' and email != ?").get<{ n: number }>(email)
    if (Number(supers?.n ?? 0) < 1) throw new HTTPException(400, { message: 'There must be at least one superadmin' })
    await db.prepare('delete from admin_sessions where email = ?').run(email)
    await db.prepare('delete from admins where email = ?').run(email)
    return c.json({ ok: true })
  })

  admin.get('/overview', async (c) => {
    const count = async (sql: string, ...params: Array<string | number>) =>
      Number((await db.prepare(sql).get<{ n: number }>(...params))?.n ?? 0)
    const since = now() - DAY
    const settled = await db
      .prepare("select amount from payments where status = 'settled'")
      .all<{ amount: string }>()
    const volume = settled.reduce((total, row) => total + BigInt(row.amount), 0n)
    return c.json({
      accounts: await count(
        'select count(*) as n from (select owner as subject from wallets union select subject from users) as everyone',
      ),
      wallets: await count('select count(*) as n from wallets'),
      agents: await count("select count(*) as n from agents where status != 'removed'"),
      payments: {
        settled: settled.length,
        refused: await count("select count(*) as n from payments where status = 'refused'"),
        failed: await count("select count(*) as n from payments where status = 'failed'"),
        volume: money(volume),
      },
      approvalsPending: await count("select count(*) as n from approvals where status = 'pending'"),
      apiKeysActive: await count('select count(*) as n from api_keys where revoked_at is null'),
      requests24h: await count('select count(*) as n from requests where created_at >= ?', since),
      errors24h: await count('select count(*) as n from requests where created_at >= ? and status >= 400', since),
      newAccounts24h: await count('select count(*) as n from users where created_at >= ?', since),
    })
  })

  admin.get('/accounts', async (c) => {
    const q = `%${(c.req.query('q') ?? '').toLowerCase()}%`
    // Everyone who has signed in with Google/GitHub, plus Freighter owners (known by their wallets).
    const rows = await db
      .prepare(
        `select everyone.subject, u.provider, u.email, u.name, everyone.first_seen,
           (select count(*) from wallets w where w.owner = everyone.subject) as wallets,
           (select count(*) from api_keys k where k.owner = everyone.subject and k.revoked_at is null) as api_keys,
           (select max(r.created_at) from requests r where r.owner = everyone.subject) as last_seen
         from (
           select subject, min(created_at) as first_seen from (
             select subject, created_at from users
             union all
             select owner as subject, created_at from wallets
           ) as seen group by subject
         ) as everyone
         left join users u on u.subject = everyone.subject
         where lower(everyone.subject || ' ' || coalesce(u.email, '') || ' ' || coalesce(u.name, '')) like ?
         order by everyone.first_seen desc limit ${limitOf(c.req.query('limit'))}`,
      )
      .all(q)
    return c.json({
      accounts: rows.map((row) => ({
        subject: row.subject,
        provider: row.provider ?? (String(row.subject).startsWith('G') ? 'freighter' : 'unknown'),
        email: row.email,
        name: row.name,
        wallets: Number(row.wallets),
        apiKeys: Number(row.api_keys),
        firstSeen: row.first_seen,
        lastSeen: row.last_seen,
      })),
    })
  })

  admin.get('/wallets', async (c) => {
    const rows = await db
      .prepare(
        `select w.*, (select count(*) from agents a where a.wallet_id = w.id and a.status != 'removed') as agents,
           (select count(*) from payments p where p.wallet_id = w.id) as payments
         from wallets w order by w.created_at desc limit ${limitOf(c.req.query('limit'))}`,
      )
      .all()
    return c.json({
      wallets: rows.map((row) => ({
        id: row.id,
        name: row.name,
        owner: row.owner,
        ownerKind: row.owner_kind,
        agents: Number(row.agents),
        payments: Number(row.payments),
        txHash: row.tx_hash,
        createdAt: row.created_at,
      })),
    })
  })

  admin.get('/agents', async (c) => {
    const rows = await db
      .prepare(
        `select a.*, w.owner from agents a join wallets w on w.id = a.wallet_id
         order by a.created_at desc limit ${limitOf(c.req.query('limit'))}`,
      )
      .all()
    return c.json({
      agents: rows.map((row) => ({
        publicKey: row.public_key,
        name: row.name,
        kind: row.kind,
        status: row.status,
        wallet: row.wallet_id,
        owner: row.owner,
        perTx: money(row.per_tx),
        budget: money(row.budget),
        windowDays: Number(row.window_secs) / DAY,
        createdAt: row.created_at,
      })),
    })
  })

  admin.get('/payments', async (c) => {
    const status = c.req.query('status')
    const where = status && ['settled', 'refused', 'failed'].includes(status) ? 'where status = ?' : ''
    const rows = await db
      .prepare(`select * from payments ${where} order by created_at desc limit ${limitOf(c.req.query('limit'))}`)
      .all(...(where ? [status!] : []))
    return c.json({
      payments: rows.map((row) => ({
        id: row.id,
        wallet: row.wallet_id,
        agent: row.agent,
        payee: row.payee,
        amount: money(row.amount),
        resource: row.resource,
        status: row.status,
        reason: row.reason,
        txHash: row.tx_hash,
        createdAt: row.created_at,
      })),
    })
  })

  admin.get('/requests', async (c) => {
    const errorsOnly = c.req.query('status') === 'error'
    const rows = await db
      .prepare(
        `select * from requests ${errorsOnly ? 'where status >= 400' : ''}
         order by created_at desc, id desc limit ${limitOf(c.req.query('limit'))}`,
      )
      .all()
    return c.json({
      requests: rows.map((row) => ({
        id: row.id,
        owner: row.owner,
        actorKind: row.actor_kind,
        method: row.method,
        path: row.path,
        status: row.status,
        latencyMs: row.latency_ms,
        error: row.error,
        createdAt: row.created_at,
      })),
    })
  })

  admin.get('/keys', async (c) => {
    const rows = await db
      .prepare(`select * from api_keys order by created_at desc limit ${limitOf(c.req.query('limit'))}`)
      .all()
    // Metadata only: key hashes never leave the API.
    return c.json({
      keys: rows.map((row) => ({
        id: row.id,
        owner: row.owner,
        name: row.name,
        mode: row.mode,
        masked: `oryne_${row.mode}_sk_••••••••${row.last4}`,
        scopes: JSON.parse(row.scopes),
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
        revokedAt: row.revoked_at,
      })),
    })
  })

  // ---------------------------------------------------------------- access

  admin.get('/access', async (c) => {
    const status = c.req.query('status')
    const rows = await db
      .prepare(
        `select a.*, u.name, u.provider,
           (select count(*) from wallets w where w.owner = a.subject) as wallets
         from access a left join users u on u.subject = a.subject
         ${status ? 'where a.status = ?' : ''}
         order by case a.status when 'requested' then 0 else 1 end, a.created_at desc
         limit ${limitOf(c.req.query('limit'), 200)}`,
      )
      .all(...(status ? [status] : []))
    return c.json({
      mode: config.access,
      entries: rows.map((row) => ({
        id: row.id,
        subject: row.subject,
        email: row.email,
        name: row.name ?? null,
        provider: row.provider ?? (row.subject && String(row.subject).startsWith('G') ? 'freighter' : null),
        note: row.note,
        status: row.status,
        noDeposit: Number(row.no_deposit ?? 0) === 1,
        wallets: Number(row.wallets ?? 0),
        createdAt: row.created_at,
        decidedAt: row.decided_at,
      })),
    })
  })

  /** Lets an email in before they ask: any sign-in with that email may create a wallet. */
  admin.post('/access', async (c) => {
    const input = (await c.req.json().catch(() => ({}))) as { email?: unknown; noDeposit?: unknown }
    const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : ''
    const noDeposit = input.noDeposit === true ? 1 : 0
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HTTPException(400, { message: 'A valid email is needed' })
    const existing = await db.prepare('select id from access where email = ? and subject is null').get<{ id: string }>(email)
    if (existing) {
      await db
        .prepare("update access set status = 'approved', no_deposit = ?, decided_at = ? where id = ?")
        .run(noDeposit, now(), existing.id)
    } else {
      await db
        .prepare("insert into access (id, email, status, no_deposit, created_at, decided_at) values (?, ?, 'approved', ?, ?, ?)")
        .run(newId('acc'), email, noDeposit, now(), now())
    }
    return c.json({ ok: true }, 201)
  })

  /**
   * approve, decline, or deposit. Approving with { noDeposit: true } lets them
   * create a wallet without the activation top-up; `deposit` with
   * { required: boolean } changes that later.
   */
  admin.post('/access/:id/:decision', async (c) => {
    const decision = c.req.param('decision')
    const input = (await c.req.json().catch(() => ({}))) as { noDeposit?: unknown; required?: unknown }
    const row = await db.prepare('select id from access where id = ?').get(c.req.param('id'))
    if (!row) throw new HTTPException(404, { message: 'No such entry' })
    if (decision === 'deposit') {
      if (typeof input.required !== 'boolean') throw new HTTPException(400, { message: 'required must be true or false' })
      await db.prepare('update access set no_deposit = ? where id = ?').run(input.required ? 0 : 1, c.req.param('id'))
      return c.json({ ok: true, noDeposit: !input.required })
    }
    const status = decision === 'approve' ? 'approved' : decision === 'decline' ? 'declined' : null
    if (!status) throw new HTTPException(404, { message: 'Not found' })
    if (status === 'approved') {
      await db
        .prepare('update access set status = ?, no_deposit = ?, decided_at = ? where id = ?')
        .run(status, input.noDeposit === true ? 1 : 0, now(), c.req.param('id'))
    } else {
      await db.prepare('update access set status = ?, decided_at = ? where id = ?').run(status, now(), c.req.param('id'))
    }
    return c.json({ ok: true, status })
  })

  // ---------------------------------------------------------------- community

  /** Who moderates the community: the ones set in the server's environment, and the ones added here. */
  admin.get('/community/moderators', async (c) => {
    const rows = await db.prepare('select who, added_at from community_moderators order by added_at desc').all<{ who: string; added_at: number }>()
    return c.json({ moderators: rows.map((row) => ({ who: row.who, addedAt: row.added_at })), fromEnvironment: config.communityModerators })
  })

  /** Adds a moderator by sign-in email, or by account (google:…, github:…, a G… address). */
  admin.post('/community/moderators', async (c) => {
    const input = (await c.req.json().catch(() => ({}))) as { who?: unknown }
    const who = typeof input.who === 'string' ? input.who.trim().toLowerCase() : ''
    const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(who) || /^(google|github|email):\S+$/.test(who) || /^g[a-z2-7]{55}$/.test(who)
    if (!valid) throw new HTTPException(400, { message: 'Use a sign-in email, or an account like google:123…' })
    await db.prepare('insert into community_moderators (who, added_at) values (?, ?) on conflict (who) do nothing').run(who, now())
    return c.json({ ok: true }, 201)
  })

  admin.post('/community/moderators/remove', async (c) => {
    const input = (await c.req.json().catch(() => ({}))) as { who?: unknown }
    const who = typeof input.who === 'string' ? input.who.trim().toLowerCase() : ''
    await db.prepare('delete from community_moderators where who = ?').run(who)
    return c.json({ ok: true })
  })

  /** What members have reported, newest first, with the post it is about. */
  admin.get('/community/reports', async (c) => {
    const rows = await db
      .prepare(
        `select p.id, p.kind, p.target, p.reason, p.created_at, u.name as reporter,
           t.id as topic_id, t.title as topic_title, r.body as reply_body
         from community_reports p
         left join users u on u.subject = p.reporter
         left join community_replies r on p.kind = 'reply' and r.id = p.target
         left join community_topics t on t.id = case when p.kind = 'topic' then p.target else r.topic end
         order by p.created_at desc limit ${limitOf(c.req.query('limit'), 100)}`,
      )
      .all()
    return c.json({
      reports: rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        reason: row.reason,
        reporter: row.reporter ?? null,
        createdAt: row.created_at,
        topicId: row.topic_id ?? null,
        topicTitle: row.topic_title ?? null,
        excerpt: row.kind === 'reply' ? String(row.reply_body ?? '').slice(0, 200) : null,
      })),
    })
  })

  /** Paid first wallets, newest first; `review` ones need a person. */
  admin.get('/activations', async (c) => {
    const rows = await db
      .prepare(`select * from activations order by created_at desc limit ${limitOf(c.req.query('limit'), 200)}`)
      .all()
    return c.json({
      activations: rows.map((row) => ({
        reference: row.reference,
        owner: row.owner,
        email: row.email,
        amount: money(row.amount),
        charge: { amount: (Number(row.charge_amount) / 100).toFixed(2), currency: row.charge_currency },
        status: row.status,
        walletId: row.wallet_id,
        error: row.error,
        createdAt: row.created_at,
        completedAt: row.completed_at,
      })),
    })
  })

  // ---------------------------------------------------------------- emergency stop

  /** Stops or resumes payments, new wallets or card top-ups. Withdrawals and pausing agents always work. */
  admin.post('/controls', async (c) => {
    const who = c.get('who')
    if (who.role !== 'superadmin') throw new HTTPException(403, { message: 'Only a superadmin can stop or resume Oryne' })
    const input = (await c.req.json().catch(() => ({}))) as Record<string, unknown>
    const next = await controls.set(input)
    console.warn(`Emergency stop changed by ${who.email}: ${JSON.stringify(next)}`)
    return c.json(next)
  })

  admin.get('/system', async (c) =>
    c.json({
      network: networkId(chain.network),
      rpcUrl: chain.network.rpcUrl,
      storage: config.databaseUrl ? 'postgres' : 'sqlite',
      sponsor: chain.sponsor.publicKey(),
      token: chain.network.token,
      walletWasmHash: chain.walletWasmHash.toString('hex'),
      publicUrl: config.publicUrl,
      webUrl: config.webUrl,
      corsOrigins: config.corsOrigins,
      features: {
        googleSignIn: !!config.oauth.google,
        githubSignIn: !!config.oauth.github,
        devLogin: config.devLogin,
        aiDebugger: !!config.deepseekApiKey,
      },
      access: config.access,
      activationUsdc: config.activationUsdc === '0' ? null : config.activationUsdc,
      multipleWallets: config.multipleWallets,
      /** Network fees the sponsor has paid today (UTC) and the daily cap, in XLM. */
      sponsorFees: await chain.budget.today(),
      /** Payments that can settle at the same time (CHANNEL_ACCOUNTS), and how many are waiting on each. */
      channels: chain.channels.status(),
      stopped: await controls.read(),
      startedAt,
    }),
  )

  return admin
}

const startedAt = Math.floor(Date.now() / 1000)
