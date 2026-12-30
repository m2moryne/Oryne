/**
 * Takes the dashboard screenshots for the website, from a local stack filled by scripts/demo-data.ts.
 *
 *   DEV_LOGIN=1 npm run dev:api ; npm run dev:merchant ; npm run dev:web
 *   node scripts/demo-data.ts > /tmp/demo.json
 *   node scripts/screenshots.ts /tmp/demo.json [light|dark]
 *
 * Starts its own headless Chrome (a separate profile: nothing of yours is used), signs it in as the demo
 * owner and writes 2x PNGs to design/screenshots/. The account is throwaway testnet data.
 */
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Keypair } from '@stellar/stellar-sdk'

const [file, themeArg] = process.argv.slice(2)
if (!file) throw new Error('Usage: node scripts/screenshots.ts <demo.json> [light|dark]')
const theme = themeArg === 'dark' ? 'dark' : 'light'
const { session, wallet } = JSON.parse(readFileSync(file, 'utf8')) as { session: { token: string; address: string; expiresAt: number }; wallet: string }

const web = process.env.WEB_URL ?? 'http://localhost:5173'
const api = process.env.ORYNE_API_URL ?? 'http://localhost:8787'
const chrome = process.env.CHROME ?? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const out = fileURLToPath(new URL('../design/screenshots/', import.meta.url))
mkdirSync(out, { recursive: true })

const owner = async <T>(path: string, init: { method?: string; body?: unknown } = {}) => {
  const response = await fetch(`${api}${path}`, {
    method: init.method ?? (init.body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${session.token}` },
    body: init.body ? JSON.stringify(init.body) : undefined,
  })
  const data = (await response.json()) as T & { error?: string }
  if (!response.ok) throw new Error(`${path}: ${data.error ?? response.status}`)
  return data
}

// What the consent screen needs: an app that is registered with Oryne, and an agent key it is asking for.
const registered = (await owner<{ apps: Array<{ id: string; name: string }> }>('/v1/apps')).apps.find((entry) => entry.name === 'Voyage')
const app =
  registered ??
  (
    await owner<{ app: { id: string } }>('/v1/apps', {
      body: {
        name: 'Voyage',
        description: 'Plans trips and pays for tickets and rooms',
        website: 'https://voyage.example',
        redirectUris: ['https://voyage.example/oryne/callback'],
      },
    })
  ).app
const detail = (await owner<{ agents: Array<{ name: string; publicKey: string }> }>(`/v1/wallets/${wallet}`)).agents
const researchKey = detail.find((agent) => agent.name === 'Research agent')?.publicKey
if (!researchKey) throw new Error('The demo data has no Research agent')
const consent =
  `/app/connect?client_id=${app.id}&redirect_uri=${encodeURIComponent('https://voyage.example/oryne/callback')}` +
  `&agent=${Keypair.random().publicKey()}&per_tx=5&budget=100&window_days=30&name=Voyage&state=demo`

const only = process.env.ONLY
const shots: Array<{ name: string; path: string; wait?: number }> = [
  { name: '1-overview', path: '/app' },
  { name: '2-agents', path: '/app/agents' },
  { name: '3-agent', path: `/app/agents/${researchKey}` },
  { name: '4-approvals', path: '/app/approvals' },
  { name: '5-activity', path: '/app/activity' },
  { name: '6-funds', path: '/app/funds' },
  { name: '7-connect', path: consent },
]

// ---- headless Chrome, driven over the DevTools protocol
const profile = mkdtempSync(join(tmpdir(), 'oryne-shots-'))
const browser = spawn(chrome, [
  '--headless=new', '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=9333', `--user-data-dir=${profile}`,
  '--no-first-run', '--window-size=1440,900', 'about:blank',
], { stdio: 'ignore' })
process.on('exit', () => browser.kill())

let target: { webSocketDebuggerUrl: string } | undefined
for (let attempt = 0; attempt < 40 && !target; attempt++) {
  await new Promise((resolve) => setTimeout(resolve, 500))
  try {
    const list = (await (await fetch('http://127.0.0.1:9333/json')).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>
    target = list.find((entry) => entry.type === 'page')
  } catch {
    // Chrome is still starting.
  }
}
if (!target) throw new Error('Chrome did not start')

const socket = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true })
  socket.addEventListener('error', reject, { once: true })
})
let next = 1
const waiting = new Map<number, (value: any) => void>()
const events: string[] = []
socket.addEventListener('message', (message) => {
  const data = JSON.parse(String(message.data))
  if (data.id && waiting.has(data.id)) waiting.get(data.id)!(data)
  else if (data.method) events.push(data.method)
})
const send = (method: string, params: Record<string, unknown> = {}) =>
  new Promise<any>((resolve) => {
    const id = next++
    waiting.set(id, resolve)
    socket.send(JSON.stringify({ id, method, params }))
  })
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function open(path: string, settle = 3500) {
  events.length = 0
  await send('Page.navigate', { url: `${web}${path}` })
  for (let i = 0; i < 60 && !events.includes('Page.loadEventFired'); i++) await pause(250)
  await pause(settle)
}

await send('Page.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false })
await open('/', 500)
await send('Runtime.evaluate', {
  expression: `localStorage.setItem('oryne.live.session', ${JSON.stringify(JSON.stringify(session))}); localStorage.setItem('oryne.dashboard.theme', '${theme}'); localStorage.setItem('oryne.mode','test')`,
})

for (const shot of shots.filter((entry) => !only || entry.name.startsWith(only))) {
  await open(shot.path, shot.wait)
  const image = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(join(out, `${shot.name}-${theme}.png`), Buffer.from(image.result.data, 'base64'))
  console.log(`${shot.name}-${theme}.png`)
}
browser.kill()
process.exit(0)
