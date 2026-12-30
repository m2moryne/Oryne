import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { Config } from './config.ts'
import { newId, now, type Db } from './db.ts'

/**
 * The community: topics and replies for people building on Oryne. Anyone can
 * read. Posting needs an Oryne account (the same sign-in as the dashboard:
 * Google, GitHub or an email code). The site itself is the separate
 * community repo; this is its backend.
 *
 * Only plain text is stored. The site decides how to show it, and never as HTML.
 */

export const categories = [
  { id: 'announcements', name: 'Announcements', text: 'News from the Oryne team', staffOnly: true, color: '#fc771f' },
  { id: 'bounties', name: 'Bounties', text: 'Small paid challenges. The team posts them, you reply with your entry', staffOnly: true, color: '#0576fe' },
  { id: 'help', name: 'Help', text: 'Stuck? Ask here', staffOnly: false, color: '#43305a' },
  { id: 'show', name: 'Show and tell', text: 'What you built with Oryne', staffOnly: false, color: '#1f7a4d' },
  { id: 'ideas', name: 'Ideas and feedback', text: 'What should we build or change?', staffOnly: false, color: '#b8aea1' },
  { id: 'integrations', name: 'Integrations', text: 'SDKs, MCP, frameworks and the languages you use', staffOnly: false, color: '#0f1b30' },
  { id: 'general', name: 'General', text: 'Anything else about agents that pay', staffOnly: false, color: '#6e1f2a' },
] as const

const TITLE_MAX = 140
const TOPIC_MAX = 8000
const REPLY_MAX = 5000
const RULES_MAX = 5000
const REWARD_MAX = 40
const WINNERS_MAX = 100
/** Per account, per hour. */
const TOPICS_PER_HOUR = 5
const REPLIES_PER_HOUR = 30
const PAGE = 20

type TopicRow = {
  id: string
  author: string
  category: string
  title: string
  body: string
  created_at: number
  last_activity: number
  replies: number
  views: number
  pinned: number
  locked: number
  deleted: number
  reward?: string | null
  winners?: number | string | null
  closes_at?: number | string | null
  rules?: string | null
  name?: string | null
  avatar?: string | null
  email?: string | null
}

type ReplyRow = { id: string; topic: string; author: string; body: string; created_at: number; deleted: number; name?: string | null; avatar?: string | null; email?: string | null }

/** First name and last initial, so a full name from Google or GitHub is not published. Stellar accounts show as G…xxxx. */
export function displayName(name: string | null | undefined, subject: string) {
  const parts = (name ?? '').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 1) return parts[0].slice(0, 30)
  if (parts.length > 1) return `${parts[0].slice(0, 24)} ${parts[parts.length - 1][0].toUpperCase()}.`
  if (/^G[A-Z2-7]{55}$/.test(subject)) return `${subject.slice(0, 4)}…${subject.slice(-4)}`
  return 'Member'
}

export function createCommunity(config: Config, db: Db) {
  const app = new Hono()

  // Moderators are the COMMUNITY_MODERATORS setting plus the ones added in the admin site (kept a few seconds, so a new one takes effect quickly).
  let added = { at: 0, who: new Set<string>() }
  async function refreshModerators() {
    if (Date.now() - added.at < 5000) return
    const rows = await db.prepare('select who from community_moderators').all<{ who: string }>()
    added = { at: Date.now(), who: new Set(rows.map((row) => row.who.toLowerCase())) }
  }
  app.use('*', async (_c, next) => {
    await refreshModerators()
    await next()
  })

  const isModerator = (subject: string, email?: string | null) => {
    const keys = [subject.toLowerCase(), ...(email ? [email.toLowerCase()] : [])]
    return keys.some((key) => config.communityModerators.includes(key) || added.who.has(key))
  }

  /** Who is signed in, or undefined. Reading never needs it. */
  async function viewer(authorization: string | undefined) {
    const token = authorization?.replace(/^Bearer\s+/i, '')
    if (!token) return undefined
    const session = await db.prepare('select address, expires_at from sessions where token = ?').get<{ address: string; expires_at: number }>(token)
    if (!session || session.expires_at < now()) return undefined
    const user = await db.prepare('select name, avatar, email from users where subject = ?').get<{ name: string | null; avatar: string | null; email: string | null }>(session.address)
    return {
      subject: session.address,
      name: displayName(user?.name, session.address),
      avatar: user?.avatar ?? null,
      moderator: isModerator(session.address, user?.email),
    }
  }

  async function requireViewer(authorization: string | undefined) {
    const who = await viewer(authorization)
    if (!who) throw new HTTPException(401, { message: 'Sign in to take part in the community' })
    return who
  }

  const text = (value: unknown, label: string, max: number, min = 1) => {
    if (typeof value !== 'string') throw new HTTPException(400, { message: `${label} is required` })
    const clean = value.replace(/\r\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim()
    if (clean.length < min) throw new HTTPException(400, { message: `${label} is too short` })
    if (clean.length > max) throw new HTTPException(400, { message: `${label} is too long (at most ${max} characters)` })
    return clean
  }

  async function json<T>(c: { req: { json(): Promise<unknown> } }): Promise<T> {
    try {
      return (await c.req.json()) as T
    } catch {
      throw new HTTPException(400, { message: 'Send JSON' })
    }
  }

  const author = (row: { author: string; name?: string | null; avatar?: string | null; email?: string | null }) => ({
    name: displayName(row.name, row.author),
    avatar: row.avatar ?? null,
    staff: isModerator(row.author, row.email),
  })

  /** The start of a post as plain text, for the list. */
  const excerpt = (body: string) => body.replace(/```[\s\S]*?```/g, ' ').replace(/[`*#>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 220)

  const topicView = (row: TopicRow, withBody = false, posters: Array<{ name: string; avatar: string | null }> = []) => ({
    id: row.id,
    category: row.category,
    title: row.deleted ? '[removed]' : row.title,
    ...(withBody ? { body: row.deleted ? '' : row.body } : {}),
    author: author(row),
    createdAt: row.created_at,
    lastActivity: row.last_activity,
    replies: row.replies,
    views: Number(row.views ?? 0),
    // A bounty opens with what it is; the steps after that don't read well on one line.
    excerpt: row.deleted ? '' : excerpt(row.category === 'bounties' ? row.body.split('\n\n')[0] : row.body),
    posters,
    pinned: !!row.pinned,
    locked: !!row.locked,
    removed: !!row.deleted,
    bounty:
      row.category === 'bounties' && !row.deleted && row.reward
        ? { reward: row.reward, winners: Number(row.winners), closesAt: Number(row.closes_at), ...(withBody ? { rules: row.rules ?? '' } : {}) }
        : null,
  })

  /** A bounty says up front what it pays, how many win and when it closes. Its rules are kept apart from the post, so the site can fold them away. */
  function bountyFields(input: { reward?: unknown; winners?: unknown; closesAt?: unknown; rules?: unknown }) {
    const winners = Number(input.winners)
    if (!Number.isInteger(winners) || winners < 1 || winners > WINNERS_MAX) throw new HTTPException(400, { message: `Winners must be a whole number from 1 to ${WINNERS_MAX}` })
    const closesAt = Number(input.closesAt)
    if (!Number.isInteger(closesAt) || closesAt <= now() || closesAt > now() + 366 * 86_400) throw new HTTPException(400, { message: 'The closing date must be in the next 12 months' })
    return { reward: text(input.reward, 'A reward', REWARD_MAX), winners, closesAt, rules: text(input.rules, 'The rules', RULES_MAX, 10) }
  }

  async function recent(table: 'community_topics' | 'community_replies', subject: string) {
    const row = await db
      .prepare(`select count(*) as n from ${table} where author = ? and created_at > ?`)
      .get<{ n: number | string }>(subject, now() - 3600)
    return Number(row?.n ?? 0)
  }

  app.get('/categories', async (c) => {
    const counts = await db.prepare('select category, count(*) as n from community_topics where deleted = 0 group by category').all<{ category: string; n: number | string }>()
    return c.json({ categories: categories.map((entry) => ({ ...entry, topics: Number(counts.find((row) => row.category === entry.id)?.n ?? 0) })) })
  })

  app.get('/me', async (c) => {
    const who = await requireViewer(c.req.header('authorization'))
    return c.json({ name: who.name, avatar: who.avatar, moderator: who.moderator })
  })

  /** The people in a topic: its author and the first few who replied. */
  async function postersOf(rows: TopicRow[]) {
    if (rows.length === 0) return new Map<string, Array<{ name: string; avatar: string | null }>>()
    const ids = rows.map((row) => row.id)
    const marks = ids.map(() => '?').join(',')
    const repliers = await db
      .prepare(
        `select r.topic, r.author, u.name, u.avatar, min(r.created_at) as first from community_replies r
         left join users u on u.subject = r.author where r.deleted = 0 and r.topic in (${marks})
         group by r.topic, r.author, u.name, u.avatar order by first asc`,
      )
      .all<{ topic: string; author: string; name: string | null; avatar: string | null }>(...ids)
    const map = new Map<string, Array<{ name: string; avatar: string | null; subject: string }>>()
    for (const row of rows) map.set(row.id, [{ subject: row.author, name: displayName(row.name, row.author), avatar: row.avatar ?? null }])
    for (const reply of repliers) {
      const list = map.get(reply.topic)!
      if (!list.some((person) => person.subject === reply.author) && list.length < 5) {
        list.push({ subject: reply.author, name: displayName(reply.name, reply.author), avatar: reply.avatar ?? null })
      }
    }
    return new Map([...map].map(([id, list]) => [id, list.map(({ name, avatar }) => ({ name, avatar }))]))
  }

  /**
   * Latest: newest activity first, pinned on top. Hot: what people are replying to and reading now, with a
   * newer topic counting for more. ?q= searches titles and posts. ?category= narrows to one.
   */
  app.get('/topics', async (c) => {
    const category = c.req.query('category')
    if (category && !categories.some((entry) => entry.id === category)) throw new HTTPException(404, { message: 'No such category' })
    const page = Math.max(1, Math.floor(Number(c.req.query('page') ?? 1)) || 1)
    const search = (c.req.query('q') ?? '').trim().toLowerCase().slice(0, 80)
    const hot = c.req.query('sort') === 'hot'
    const params: Array<string | number> = []
    let where = 't.deleted = 0'
    if (category) {
      where += ' and t.category = ?'
      params.push(category)
    }
    if (search) {
      where += ' and (lower(t.title) like ? or lower(t.body) like ?)'
      params.push(`%${search}%`, `%${search}%`)
    }
    const select = `select t.*, u.name, u.avatar, u.email from community_topics t left join users u on u.subject = t.author where ${where}`
    if (hot) {
      const rows = await db.prepare(`${select} order by t.last_activity desc limit 200`).all<TopicRow>(...params)
      const score = (row: TopicRow) => {
        const hours = Math.max(0, (now() - row.last_activity) / 3600)
        return ((Number(row.replies) * 4 + Number(row.views) + 1) * (row.pinned ? 2 : 1)) / Math.pow(hours + 2, 1.3)
      }
      const ranked = rows.sort((a, b) => score(b) - score(a))
      const slice = ranked.slice((page - 1) * PAGE, page * PAGE)
      const posters = await postersOf(slice)
      return c.json({ topics: slice.map((row) => topicView(row, false, posters.get(row.id))), page, hasMore: ranked.length > page * PAGE })
    }
    const rows = await db.prepare(`${select} order by t.pinned desc, t.last_activity desc limit ? offset ?`).all<TopicRow>(...params, PAGE + 1, (page - 1) * PAGE)
    const slice = rows.slice(0, PAGE)
    const posters = await postersOf(slice)
    return c.json({ topics: slice.map((row) => topicView(row, false, posters.get(row.id))), page, hasMore: rows.length > PAGE })
  })

  /** Counted once per visitor per topic by the site (it remembers what this browser has already counted). */
  app.post('/topics/:id/view', async (c) => {
    await db.prepare('update community_topics set views = views + 1 where id = ? and deleted = 0').run(c.req.param('id'))
    return c.json({ ok: true })
  })

  app.get('/topics/:id', async (c) => {
    const who = await viewer(c.req.header('authorization'))
    const row = await db
      .prepare(
        `select t.*, u.name, u.avatar, u.email from community_topics t left join users u on u.subject = t.author where t.id = ?`,
      )
      .get<TopicRow>(c.req.param('id'))
    if (!row || (row.deleted && !who?.moderator)) throw new HTTPException(404, { message: 'That topic is gone' })
    const replies = await db
      .prepare(
        `select r.*, u.name, u.avatar, u.email from community_replies r left join users u on u.subject = r.author
         where r.topic = ? order by r.created_at asc limit 500`,
      )
      .all<ReplyRow>(row.id)
    return c.json({
      topic: topicView(row, true),
      replies: replies.map((reply) => ({
        id: reply.id,
        body: reply.deleted && !who?.moderator ? '' : reply.body,
        author: author(reply),
        createdAt: reply.created_at,
        removed: !!reply.deleted,
        mine: who?.subject === reply.author,
      })),
      mine: who?.subject === row.author,
    })
  })

  app.post('/topics', async (c) => {
    const who = await requireViewer(c.req.header('authorization'))
    const input = await json<{ category?: unknown; title?: unknown; body?: unknown; reward?: unknown; winners?: unknown; closesAt?: unknown; rules?: unknown }>(c)
    const category = categories.find((entry) => entry.id === input.category)
    if (!category) throw new HTTPException(400, { message: 'Pick a category' })
    if (category.staffOnly && !who.moderator) throw new HTTPException(403, { message: 'Only the Oryne team posts here' })
    const title = text(input.title, 'A title', TITLE_MAX, 4)
    const body = text(input.body, 'The post', TOPIC_MAX, 10)
    const bounty = category.id === 'bounties' ? bountyFields(input) : null
    if ((await recent('community_topics', who.subject)) >= TOPICS_PER_HOUR && !who.moderator) {
      throw new HTTPException(429, { message: 'That’s a lot of topics in an hour. Try again a bit later.' })
    }
    const id = newId('t')
    const at = now()
    await db
      .prepare('insert into community_topics (id, author, category, title, body, created_at, last_activity, reward, winners, closes_at, rules) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, who.subject, category.id, title, body, at, at, bounty?.reward, bounty?.winners, bounty?.closesAt, bounty?.rules)
    return c.json({ id }, 201)
  })

  app.post('/topics/:id/replies', async (c) => {
    const who = await requireViewer(c.req.header('authorization'))
    const topic = await db.prepare('select id, locked, deleted, closes_at from community_topics where id = ?').get<{ id: string; locked: number; deleted: number; closes_at: number | string | null }>(c.req.param('id'))
    if (!topic || topic.deleted) throw new HTTPException(404, { message: 'That topic is gone' })
    if (topic.locked && !who.moderator) throw new HTTPException(403, { message: 'This topic is closed to new replies' })
    if (topic.closes_at && Number(topic.closes_at) <= now() && !who.moderator) throw new HTTPException(403, { message: 'This bounty has closed. No more entries.' })
    const input = await json<{ body?: unknown }>(c)
    const body = text(input.body, 'The reply', REPLY_MAX)
    if ((await recent('community_replies', who.subject)) >= REPLIES_PER_HOUR && !who.moderator) {
      throw new HTTPException(429, { message: 'That’s a lot of replies in an hour. Try again a bit later.' })
    }
    const same = await db
      .prepare('select id from community_replies where author = ? and topic = ? and body = ? and created_at > ?')
      .get(who.subject, topic.id, body, now() - 600)
    if (same) throw new HTTPException(409, { message: 'You already posted that' })
    const id = newId('r')
    const at = now()
    await db.prepare('insert into community_replies (id, topic, author, body, created_at) values (?, ?, ?, ?, ?)').run(id, topic.id, who.subject, body, at)
    await db.prepare('update community_topics set replies = replies + 1, last_activity = ? where id = ?').run(at, topic.id)
    return c.json({ id }, 201)
  })

  /** An author can remove their own post; a moderator can remove anyone's. Removed, not erased: moderators can still see it. */
  app.delete('/topics/:id', async (c) => {
    const who = await requireViewer(c.req.header('authorization'))
    const row = await db.prepare('select author from community_topics where id = ?').get<{ author: string }>(c.req.param('id'))
    if (!row) throw new HTTPException(404, { message: 'That topic is gone' })
    if (row.author !== who.subject && !who.moderator) throw new HTTPException(403, { message: 'Only the author or a moderator can remove this' })
    await db.prepare('update community_topics set deleted = 1 where id = ?').run(c.req.param('id'))
    return c.json({ ok: true })
  })

  app.delete('/replies/:id', async (c) => {
    const who = await requireViewer(c.req.header('authorization'))
    const row = await db.prepare('select author, topic, deleted from community_replies where id = ?').get<{ author: string; topic: string; deleted: number }>(c.req.param('id'))
    if (!row) throw new HTTPException(404, { message: 'That reply is gone' })
    if (row.author !== who.subject && !who.moderator) throw new HTTPException(403, { message: 'Only the author or a moderator can remove this' })
    if (!row.deleted) {
      await db.prepare('update community_replies set deleted = 1 where id = ?').run(c.req.param('id'))
      await db.prepare('update community_topics set replies = replies - 1 where id = ? and replies > 0').run(row.topic)
    }
    return c.json({ ok: true })
  })

  for (const action of ['pin', 'lock'] as const) {
    app.post(`/topics/:id/${action}`, async (c) => {
      const who = await requireViewer(c.req.header('authorization'))
      if (!who.moderator) throw new HTTPException(403, { message: 'Moderators only' })
      const { value } = await json<{ value?: unknown }>(c)
      const column = action === 'pin' ? 'pinned' : 'locked'
      await db.prepare(`update community_topics set ${column} = ? where id = ?`).run(value === false ? 0 : 1, c.req.param('id'))
      return c.json({ ok: true })
    })
  }

  app.post('/report', async (c) => {
    const who = await requireViewer(c.req.header('authorization'))
    const input = await json<{ kind?: unknown; target?: unknown; reason?: unknown }>(c)
    if (input.kind !== 'topic' && input.kind !== 'reply') throw new HTTPException(400, { message: 'Report a topic or a reply' })
    const target = text(input.target, 'What you are reporting', 40)
    const reason = text(input.reason, 'A reason', 500, 3)
    await db
      .prepare('insert into community_reports (id, kind, target, reporter, reason, created_at) values (?, ?, ?, ?, ?, ?)')
      .run(newId('rep'), input.kind, target, who.subject, reason, now())
    return c.json({ ok: true }, 201)
  })

  /** Moderators: what has been reported and not yet dealt with. */
  app.get('/reports', async (c) => {
    const who = await requireViewer(c.req.header('authorization'))
    if (!who.moderator) throw new HTTPException(403, { message: 'Moderators only' })
    const reports = await db.prepare('select id, kind, target, reason, created_at from community_reports order by created_at desc limit 100').all()
    return c.json({ reports })
  })

  return app
}
