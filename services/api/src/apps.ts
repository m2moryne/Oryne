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

export const appView = (row: AppRow) => ({
  id: row.id,
  name: row.name,
  description: row.description,
  website: row.website,
  redirectUris: JSON.parse(row.redirect_uris) as string[],
  createdAt: Number(row.created_at),
})

/** What anyone may see about an app: enough for the consent screen. */
export const publicAppView = (row: AppRow) => ({
  id: row.id,
  name: row.name,
  description: row.description,
  website: row.website,
})
