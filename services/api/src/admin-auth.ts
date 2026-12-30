import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

/**
 * Passwords for the admin site. Only a salted scrypt hash is kept, in the form
 * scrypt$<salt hex>$<key hex>. It is the same format ADMIN_PASSWORD_HASH takes in the environment
 * (made by `node scripts/admin-password.ts` in services/api).
 */

const KEY_LENGTH = 64

const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) => scrypt(password, salt, KEY_LENGTH, (error, key) => (error ? reject(error) : resolve(key))))

export async function hashPassword(password: string) {
  const salt = randomBytes(16)
  return `scrypt$${salt.toString('hex')}$${(await derive(password, salt)).toString('hex')}`
}

export const isPasswordHash = (value: string) => /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/.test(value)

export async function verifyPassword(password: string, stored: string) {
  if (!isPasswordHash(stored)) return false
  const [, salt, key] = stored.split('$')
  const given = await derive(password, Buffer.from(salt, 'hex'))
  return timingSafeEqual(given, Buffer.from(key, 'hex'))
}

/** Why a new password is not good enough, or null. */
export function passwordProblem(password: unknown) {
  if (typeof password !== 'string') return 'A password is required'
  if (password.length < 12) return 'Use at least 12 characters'
  if (password.length > 200) return 'That password is too long'
  if (/^(.)\1+$/.test(password)) return 'Choose something less repetitive'
  return null
}
