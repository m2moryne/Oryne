/**
 * Makes the hash for an admin password, to put in ADMIN_PASSWORD_HASH on the server.
 *
 *   node scripts/admin-password.ts            makes a strong password and prints it with its hash
 *   node scripts/admin-password.ts "my pass"  prints the hash of the password you give
 *
 * Only the hash goes on the server. The first thing the admin does after signing in is replace the password.
 */
import { randomBytes } from 'node:crypto'
import { hashPassword, passwordProblem } from '../src/admin-auth.ts'

const given = process.argv[2]
const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const password = given ?? Array.from(randomBytes(24), (byte) => alphabet[byte % alphabet.length]).join('')
const problem = passwordProblem(password)
if (problem) {
  console.error(problem)
  process.exit(1)
}
if (!given) console.log(`password: ${password}`)
console.log(`ADMIN_PASSWORD_HASH=${await hashPassword(password)}`)
