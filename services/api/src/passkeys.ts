import { createHash, createPublicKey, verify } from 'node:crypto'
import type { PasskeyAssertion } from '@oryne/core'

/** Checks on passkeys that need no network: whether a key is real, and which key signed. */

/** A wallet's passkeys, as hex. */
export type OwnerKeys = { passkey: string | null; backup: string | null }

/** Throws unless these are 65 bytes naming a point on P-256. */
const keyOf = (raw: Buffer) =>
  createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: raw.subarray(1, 33).toString('base64url'), y: raw.subarray(33).toString('base64url') },
    format: 'jwk',
  })

/** Whether this 65-byte public key (hex) made the assertion. */
function madeBy(publicKey: string | null, assertion: PasskeyAssertion) {
  if (!publicKey) return false
  try {
    const key = keyOf(Buffer.from(publicKey, 'hex'))
    const clientHash = createHash('sha256').update(assertion.clientDataJson).digest()
    return verify('sha256', Buffer.concat([assertion.authenticatorData, clientHash]), { key, dsaEncoding: 'ieee-p1363' }, assertion.signature)
  } catch {
    return false
  }
}

/** Which of the wallet's two passkeys signed. The contract checks it again; this only picks which one to name. */
export const signedWith = (keys: OwnerKeys, assertion: PasskeyAssertion): 'Passkey' | 'Backup' =>
  madeBy(keys.backup, assertion) ? 'Backup' : 'Passkey'

/** Whether a 65-byte key is a real point on P-256. A wallet given one that isn't could never be opened again. */
export function isRealKey(raw: Uint8Array) {
  try {
    keyOf(Buffer.from(raw))
    return raw.length === 65 && raw[0] === 0x04
  } catch {
    return false
  }
}
