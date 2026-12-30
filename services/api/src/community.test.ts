import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createCommunity, displayName } from './community.ts'
import { openDb, now } from './db.ts'
import { returnTarget } from './oauth.ts'
import type { Config } from './config.ts'

const config = { communityUrl: 'https://community.oryne.org', communityModerators: ['google:mod'] } as unknown as Config

async function setup() {
  const db = await openDb({ dataDir: mkdtempSync(join(tmpdir(), 'oryne-community-')) })
  const sign = async (subject: string, name: string) => {
    await db.prepare('insert into users (subject, provider, email, name, avatar, created_at) values (?, ?, ?, ?, ?, ?)').run(subject, 'google', `${name}@example.com`, name, null, now())
    await db.prepare('insert into sessions (token, address, expires_at) values (?, ?, ?)').run(`tok-${subject}`, subject, now() + 3600)
    return { authorization: `Bearer tok-${subject}`, 'content-type': 'application/json' }
  }
  return { app: createCommunity(config, db), db, sign }
}

const post = (app: ReturnType<typeof createCommunity>, path: string, headers: Record<string, string> | undefined, body: unknown) =>
  app.request(path, { method: 'POST', headers, body: JSON.stringify(body) })

test('names show a first name and last initial, never the full name', () => {
  assert.equal(displayName('Ada Lovelace', 'google:1'), 'Ada L.')
  assert.equal(displayName('Ada', 'google:1'), 'Ada')
  assert.equal(displayName(null, 'google:1'), 'Member')
  assert.equal(displayName(null, `G${'A'.repeat(55)}`), 'GAAA…AAAA')
})

test('anyone can read, but posting needs a sign-in', async () => {
  const { app } = await setup()
  assert.equal((await app.request('/topics')).status, 200)
  assert.equal((await post(app, '/topics', undefined, { category: 'help', title: 'Hello there', body: 'A question about mandates' })).status, 401)
})

test('a topic, a reply, and the list and counts that follow', async () => {
  const { app, sign } = await setup()
  const ada = await sign('google:ada', 'Ada Lovelace')
  const created = await post(app, '/topics', ada, { category: 'help', title: 'How do mandates expire?', body: 'I set an expiry date but want to extend it.' })
  assert.equal(created.status, 201)
  const { id } = (await created.json()) as { id: string }
  const reply = await post(app, `/topics/${id}/replies`, await sign('github:bob', 'Bob'), { body: 'Replace the agent’s mandate from the dashboard.' })
  assert.equal(reply.status, 201)
  const topic = (await (await app.request(`/topics/${id}`)).json()) as { topic: { author: { name: string }; replies: number }; replies: Array<{ body: string }> }
  assert.equal(topic.topic.author.name, 'Ada L.')
  assert.equal(topic.topic.replies, 1)
  assert.equal(topic.replies.length, 1)
  const list = (await (await app.request('/topics?category=help')).json()) as { topics: Array<{ id: string }> }
  assert.deepEqual(list.topics.map((entry) => entry.id), [id])
})

test('input is checked, and the announcements category is for the team', async () => {
  const { app, sign } = await setup()
  const ada = await sign('google:ada', 'Ada')
  assert.equal((await post(app, '/topics', ada, { category: 'nope', title: 'Hello there', body: 'long enough body' })).status, 400)
  assert.equal((await post(app, '/topics', ada, { category: 'help', title: 'x', body: 'long enough body' })).status, 400)
  assert.equal((await post(app, '/topics', ada, { category: 'announcements', title: 'Big news', body: 'long enough body' })).status, 403)
  const mod = await sign('google:mod', 'Mia')
  assert.equal((await post(app, '/topics', mod, { category: 'announcements', title: 'Big news', body: 'long enough body' })).status, 201)
})

test('a locked topic takes no replies; removing is for the author and moderators only', async () => {
  const { app, sign } = await setup()
  const ada = await sign('google:ada', 'Ada')
  const bob = await sign('github:bob', 'Bob')
  const mod = await sign('google:mod', 'Mia')
  const { id } = (await (await post(app, '/topics', ada, { category: 'general', title: 'A topic here', body: 'with a decent body' })).json()) as { id: string }
  assert.equal((await post(app, `/topics/${id}/lock`, bob, {})).status, 403)
  assert.equal((await post(app, `/topics/${id}/lock`, mod, { value: true })).status, 200)
  assert.equal((await post(app, `/topics/${id}/replies`, bob, { body: 'late reply' })).status, 403)
  assert.equal((await app.request(`/topics/${id}`, { method: 'DELETE', headers: bob })).status, 403)
  assert.equal((await app.request(`/topics/${id}`, { method: 'DELETE', headers: ada })).status, 200)
  assert.equal((await app.request(`/topics/${id}`)).status, 404)
})

test('the same reply twice is refused, and hourly limits hold', async () => {
  const { app, sign } = await setup()
  const ada = await sign('google:ada', 'Ada')
  const { id } = (await (await post(app, '/topics', ada, { category: 'general', title: 'A topic here', body: 'with a decent body' })).json()) as { id: string }
  assert.equal((await post(app, `/topics/${id}/replies`, ada, { body: 'same words' })).status, 201)
  assert.equal((await post(app, `/topics/${id}/replies`, ada, { body: 'same words' })).status, 409)
  for (let i = 0; i < 4; i++) await post(app, '/topics', ada, { category: 'general', title: `Topic number ${i}`, body: 'with a decent body' })
  assert.equal((await post(app, '/topics', ada, { category: 'general', title: 'One too many', body: 'with a decent body' })).status, 429)
})

test('sign-in may return to the dashboard or the community site, and nowhere else', () => {
  assert.equal(returnTarget(config, '/app/developers'), '/app/developers')
  assert.equal(returnTarget(config, 'https://community.oryne.org/t/abc?x=1'), 'https://community.oryne.org/t/abc?x=1')
  assert.equal(returnTarget(config, 'https://evil.example/steal'), '/app')
  assert.equal(returnTarget(config, 'https://community.oryne.org.evil.example/x'), '/app')
  assert.equal(returnTarget(config, 'https://community.oryne.org/x#frag'), '/app')
})

test('the list shows who took part, counts views once told, finds words, and ranks hot topics', async () => {
  const { app, sign } = await setup()
  const ada = await sign('google:ada', 'Ada Lovelace')
  const bob = await sign('github:bob', 'Bob Stone')
  const first = (await (await post(app, '/topics', ada, { category: 'help', title: 'Mandates and expiry', body: 'How does an expiry date work for an agent?' })).json()) as { id: string }
  const second = (await (await post(app, '/topics', ada, { category: 'general', title: 'Quiet topic here', body: 'Nothing much to say about it' })).json()) as { id: string }
  await post(app, `/topics/${first.id}/replies`, bob, { body: 'It stops the agent at the date.' })
  await post(app, `/topics/${first.id}/view`, undefined, {})
  await post(app, `/topics/${first.id}/view`, undefined, {})

  const latest = (await (await app.request('/topics')).json()) as { topics: Array<{ id: string; views: number; replies: number; posters: Array<{ name: string }>; excerpt: string }> }
  const item = latest.topics.find((entry) => entry.id === first.id)!
  assert.equal(item.views, 2)
  assert.equal(item.replies, 1)
  assert.deepEqual(item.posters.map((person) => person.name), ['Ada L.', 'Bob S.'])
  assert.match(item.excerpt, /expiry date/)

  const hot = (await (await app.request('/topics?sort=hot')).json()) as { topics: Array<{ id: string }> }
  assert.equal(hot.topics[0].id, first.id)
  assert.equal(hot.topics.length, 2)

  const found = (await (await app.request('/topics?q=quiet')).json()) as { topics: Array<{ id: string }> }
  assert.deepEqual(found.topics.map((entry) => entry.id), [second.id])

  const cats = (await (await app.request('/categories')).json()) as { categories: Array<{ id: string; topics: number; color: string }> }
  assert.equal(cats.categories.find((entry) => entry.id === 'help')!.topics, 1)
  assert.match(cats.categories[0].color, /^#[0-9a-f]{6}$/)
})

test('moderators added in the admin site take effect without touching the server settings', async () => {
  const { app, db, sign } = await setup()
  const grace = await sign('google:grace', 'Grace')
  assert.equal((await post(app, '/topics', grace, { category: 'announcements', title: 'Big news', body: 'long enough body' })).status, 403)
  await db.prepare('insert into community_moderators (who, added_at) values (?, ?)').run('grace@example.com', now())
  // The list is remembered for a few seconds, so use a fresh community for the "after".
  const again = createCommunity(config, db)
  assert.equal((await post(again, '/topics', grace, { category: 'announcements', title: 'Big news', body: 'long enough body' })).status, 201)
})

test('a bounty: only moderators post one, it needs its terms, and entries stop when it closes', async () => {
  const { app, db, sign } = await setup()
  const ada = await sign('google:ada', 'Ada Lovelace')
  const mod = await sign('google:mod', 'Mia')
  const bounty = { category: 'bounties', title: 'Make a first payment', body: 'Pay for a quote from code.\n\nWhat to do:\n\n- Install it', reward: 'KSh 300', winners: 2, closesAt: now() + 86_400, rules: '- Testnet only\n- One entry each' }
  assert.equal((await post(app, '/topics', ada, bounty)).status, 403)
  for (const wrong of [{ reward: '' }, { winners: 0 }, { winners: 1.5 }, { closesAt: now() - 1 }, { closesAt: undefined }, { rules: '' }]) {
    assert.equal((await post(app, '/topics', mod, { ...bounty, ...wrong })).status, 400, JSON.stringify(wrong))
  }
  const { id } = (await (await post(app, '/topics', mod, bounty)).json()) as { id: string }

  type Shown = { excerpt: string; bounty: { reward: string; winners: number; closesAt: number; rules?: string } | null }
  const read = async () => ((await (await app.request(`/topics/${id}`)).json()) as { topic: Shown }).topic.bounty
  assert.deepEqual(await read(), { reward: 'KSh 300', winners: 2, closesAt: bounty.closesAt, rules: bounty.rules })
  const [listed] = ((await (await app.request('/topics?category=bounties')).json()) as { topics: Shown[] }).topics
  assert.equal(listed.excerpt, 'Pay for a quote from code.')
  assert.deepEqual(listed.bounty, { reward: 'KSh 300', winners: 2, closesAt: bounty.closesAt })

  assert.equal((await post(app, `/topics/${id}/replies`, ada, { body: 'My entry' })).status, 201)
  await db.prepare('update community_topics set closes_at = ? where id = ?').run(now() - 1, id)
  assert.equal((await post(app, `/topics/${id}/replies`, ada, { body: 'A late entry' })).status, 403)
  assert.equal((await post(app, `/topics/${id}/replies`, mod, { body: 'And the winners are' })).status, 201)

  // Terms sent with an ordinary topic are ignored.
  const plain = (await (await post(app, '/topics', ada, { ...bounty, category: 'general' })).json()) as { id: string }
  assert.equal(((await (await app.request(`/topics/${plain.id}`)).json()) as { topic: Shown }).topic.bounty, null)
})
