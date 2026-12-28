import { randomBytes } from 'node:crypto'
import { lookup, resolveTxt } from 'node:dns/promises'
import { request } from 'node:https'
import { isIP, type LookupFunction } from 'node:net'
import { HTTPException } from 'hono/http-exception'

/**
 * Apps that let their users connect an Oryne wallet ("Connect with Oryne").
 * An app is registered once by a developer; its users then approve a
 * mandate for the app's agent key on a consent screen in the dashboard.
 * Registering an app gives it no access to anything: only a user's signature
 * adds an agent to a wallet, and the contract enforces the limits.
 */

export const MAX_APPS_PER_OWNER = 20
export const MAX_REDIRECT_URIS = 10

export type AppRow = {
  id: string
  owner: string
  name: string
  description: string
  website: string
  redirect_uris: string
  created_at: number
  verify_token: string | null
  verified_host: string | null
  verified_at: number | null
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Schemes that can run code or read files in the browser: never a redirect target. */
const BLOCKED_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'blob:', 'vbscript:', 'about:', 'ftp:', 'ws:', 'wss:'])

/**
 * A redirect URI is where the user returns to after approving. It must be:
 * https (http only for localhost, for development), or a custom scheme for a
 * mobile or desktop app (like `myapp://oryne/callback`). No fragments, and no
 * credentials in the address.
 */
export function checkRedirectUri(value: unknown): string {
  if (typeof value !== 'string' || value.length > 300) {
    throw new HTTPException(400, { message: 'Each redirect URI must be a text address of at most 300 characters' })
  }
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new HTTPException(400, { message: `"${value}" is not a full address, like https://example.com/oryne/callback` })
  }
  if (BLOCKED_SCHEMES.has(url.protocol)) {
    throw new HTTPException(400, { message: `Redirect URIs cannot use ${url.protocol}` })
  }
  if (url.hash) throw new HTTPException(400, { message: 'Redirect URIs cannot contain a # fragment' })
  if (url.username || url.password) throw new HTTPException(400, { message: 'Redirect URIs cannot contain a username or password' })
  if (url.protocol === 'http:' && !LOCAL_HOSTS.has(url.hostname)) {
    throw new HTTPException(400, { message: 'Redirect URIs must use https (http is only for localhost)' })
  }
  if (url.protocol === 'https:' || url.protocol === 'http:') {
    if (!url.hostname) throw new HTTPException(400, { message: 'Redirect URIs need a host name' })
  } else if (!/^[a-z][a-z0-9+.-]*:$/.test(url.protocol) || url.protocol.length < 4) {
    throw new HTTPException(400, { message: 'Custom-scheme redirect URIs need a scheme of at least three letters, like myapp://' })
  }
  return url.toString()
}

export function checkRedirectUris(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new HTTPException(400, { message: 'Add at least one redirect URI' })
  }
  if (value.length > MAX_REDIRECT_URIS) {
    throw new HTTPException(400, { message: `At most ${MAX_REDIRECT_URIS} redirect URIs` })
  }
  return [...new Set(value.map(checkRedirectUri))]
}

/** A redirect URI is allowed only if it matches a registered one exactly. No prefixes, no wildcards. */
export function redirectAllowed(row: Pick<AppRow, 'redirect_uris'>, uri: string): boolean {
  let normalised: string
  try {
    normalised = new URL(uri).toString()
  } catch {
    return false
  }
  return (JSON.parse(row.redirect_uris) as string[]).includes(normalised)
}

export function checkWebsite(value: unknown): string {
  if (value === undefined || value === null || value === '') return ''
  let url: URL
  try {
    url = new URL(String(value))
  } catch {
    throw new HTTPException(400, { message: 'website must be a full address, like https://example.com' })
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) {
    throw new HTTPException(400, { message: 'website must use https' })
  }
  return url.toString()
}

export function checkText(value: unknown, field: string, max: number, required = false): string {
  const text = value === undefined || value === null ? '' : String(value).trim()
  if (required && !text) throw new HTTPException(400, { message: `${field} is required` })
  if (text.length > max) throw new HTTPException(400, { message: `${field} can be at most ${max} characters` })
  return text
}

export const newVerifyToken = () => `oryne-verify-${randomBytes(18).toString('base64url')}`

export const hostOfWebsite = (website: string) => {
  try {
    return website ? new URL(website).hostname : ''
  } catch {
    return ''
  }
}

/** Verified means: the developer proved they control the website's host, and it is still the host on file. */
export const isVerified = (row: Pick<AppRow, 'website' | 'verified_host'>) =>
  Boolean(row.verified_host) && row.verified_host === hostOfWebsite(row.website)

/** Whether a redirect address is on the app's own website (same host or a subdomain). Null for custom schemes. */
export function redirectOnWebsite(website: string, redirectUri: string): boolean | null {
  let redirect: URL
  try {
    redirect = new URL(redirectUri)
  } catch {
    return null
  }
  if (redirect.protocol !== 'https:' && redirect.protocol !== 'http:') return null
  const site = hostOfWebsite(website)
  if (!site) return false
  return redirect.hostname === site || redirect.hostname.endsWith(`.${site}`)
}

export const appView = (row: AppRow) => ({
  id: row.id,
  name: row.name,
  description: row.description,
  website: row.website,
  redirectUris: JSON.parse(row.redirect_uris) as string[],
  createdAt: Number(row.created_at),
  verified: isVerified(row),
  verification: {
    host: hostOfWebsite(row.website),
    token: row.verify_token ?? '',
    file: `https://${hostOfWebsite(row.website) || 'your-site'}/.well-known/oryne-app.txt`,
    dns: `_oryne-verify.${hostOfWebsite(row.website) || 'your-site'}  TXT  "oryne-verify=${row.verify_token ?? ''}"`,
  },
})

/** What anyone may see about an app: enough for the consent screen. */
export const publicAppView = (row: AppRow, redirectUri?: string) => ({
  id: row.id,
  name: row.name,
  description: row.description,
  website: row.website,
  verified: isVerified(row),
  /** Does the user return to the app's own website? False is worth a warning; null for mobile-app schemes. */
  redirectOnWebsite: redirectUri ? redirectOnWebsite(row.website, redirectUri) : null,
})

// ------------------------------------------------------------ verification

/** Addresses a server must never be sent to on a stranger's say-so: loopback, private, link-local, metadata. */
export function isPublicAddress(address: string): boolean {
  const version = isIP(address)
  if (version === 4) {
    const [a, b] = address.split('.').map(Number)
    if (a === 0 || a === 10 || a === 127) return false
    if (a === 100 && b >= 64 && b <= 127) return false // carrier-grade NAT
    if (a === 169 && b === 254) return false // link-local, cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return false
    if (a === 192 && (b === 168 || b === 0)) return false
    if (a === 198 && (b === 18 || b === 19)) return false
    return a < 224 // multicast and reserved
  }
  if (version === 6) {
    const lower = address.toLowerCase()
    if (lower === '::' || lower === '::1') return false
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) return false
    if (lower.startsWith('fc') || lower.startsWith('fd')) return false // unique local
    if (lower.startsWith('::ffff:')) return isPublicAddress(lower.slice(7)) // IPv4-mapped
    return true
  }
  return false
}

/** DNS lookup that refuses non-public addresses at connection time, so a name can't switch to an internal one after the check. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { all: true, verbatim: true })
    .then((addresses) => {
      const safe = addresses.filter((entry) => isPublicAddress(entry.address))
      if (safe.length === 0) throw new Error('That address is not on the public internet')
      if ((options as { all?: boolean }).all) return callback(null, safe as never, undefined as never)
      callback(null, safe[0].address, safe[0].family)
    })
    .catch((error) => callback(error as NodeJS.ErrnoException, '', 4))
}

function fetchSmallText(url: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'GET', lookup: publicLookup, timeout: 5000, headers: { 'user-agent': 'oryne-app-verifier' } }, (res) => {
      // No redirects: the file must be exactly where it is documented to be.
      if (res.statusCode !== 200) {
        res.resume()
        return reject(new Error(`${url} answered ${res.statusCode}`))
      }
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (chunk: string) => {
        body += chunk
        if (body.length > 4096) {
          req.destroy()
          reject(new Error('The file is too large'))
        }
      })
      res.on('end', () => resolve(body))
    })
    req.on('timeout', () => req.destroy(new Error('Timed out')))
    req.on('error', reject)
    req.end()
  })
}

/**
 * Checks that the developer controls the app's website: either the token is
 * in https://<host>/.well-known/oryne-app.txt, or in a TXT record at
 * _oryne-verify.<host>. Returns the host that was proven.
 */
export async function verifyDomain(
  row: Pick<AppRow, 'website' | 'verify_token'>,
  io: { fetchText?: (url: string) => Promise<string>; txt?: (name: string) => Promise<string[][]> } = {},
): Promise<string> {
  const host = hostOfWebsite(row.website)
  if (!row.website || !host) throw new HTTPException(400, { message: 'Add your website to the app first' })
  if (new URL(row.website).protocol !== 'https:' || isIP(host) || host === 'localhost') {
    throw new HTTPException(400, { message: 'Only an https website with a domain name can be verified' })
  }
  const token = row.verify_token
  if (!token) throw new HTTPException(400, { message: 'This app has no verification token' })

  const problems: string[] = []
  try {
    const text = await (io.fetchText ?? fetchSmallText)(`https://${host}/.well-known/oryne-app.txt`)
    if (text.split(/\s+/).includes(token)) return host
    problems.push('the file does not contain the token')
  } catch (error) {
    problems.push(`file: ${(error as Error).message}`)
  }
  try {
    const records = await (io.txt ?? resolveTxt)(`_oryne-verify.${host}`)
    if (records.some((chunks) => chunks.join('') === `oryne-verify=${token}`)) return host
    problems.push('no TXT record with the token')
  } catch {
    problems.push('no TXT record found')
  }
  throw new HTTPException(400, { message: `Couldn't verify ${host}: ${problems.join('; ')}` })
}
