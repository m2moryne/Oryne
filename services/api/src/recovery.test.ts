import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { compactSignature, publicKeyFromSpki, StellarError } from '@oryne/core'
import { openDb } from './db.ts'
import { isRealKey, signedWith } from './passkeys.ts'
import { createRecoveryWatch, isMissingFunction, recoveryEmail } from './recovery.ts'
import { checkPasskey } from './wallets.ts'

const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest()

function passkey() {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const raw = publicKeyFromSpki(new Uint8Array(publicKey.export({ format: 'der', type: 'spki' })))
  return {
    raw,
    hex: Buffer.from(raw).toString('hex'),
    assert() {
      const authenticatorData = new Uint8Array(randomBytes(37))
      const clientDataJson = new Uint8Array(Buffer.from('{"type":"webauthn.get"}'))
      const signature = compactSignature(sign('sha256', Buffer.concat([authenticatorData, sha256(clientDataJson)]), privateKey))
      return { authenticatorData, clientDataJson, signature }
    },
  }
}

test('the API tells which of the two passkeys signed', () => {
  const [first, backup, other] = [passkey(), passkey(), passkey()]
  const keys = { passkey: first.hex, backup: backup.hex }
  assert.equal(signedWith(keys, first.assert()), 'Passkey')
  assert.equal(signedWith(keys, backup.assert()), 'Backup')
  // The contract refuses this one; the API doesn't decide.
  assert.equal(signedWith(keys, other.assert()), 'Passkey')
  assert.equal(signedWith({ passkey: first.hex, backup: null }, backup.assert()), 'Passkey')
})

test('a key that is no point on the curve is refused, since it would lock the wallet', () => {
  assert.equal(isRealKey(passkey().raw), true)
  const wrong = passkey().raw
  wrong[64] ^= 1
  assert.equal(isRealKey(wrong), false)
  assert.equal(isRealKey(new Uint8Array(65)), false)
  assert.throws(() => checkPasskey({ publicKey: Buffer.from(wrong).toString('base64url'), credentialId: 'c' }), /P-256/)
  assert.throws(() => checkPasskey({ publicKey: Buffer.from(passkey().raw).toString('base64url') }), /credentialId/)
})

test('a missing function means an old wallet; a network error does not', () => {
  assert.equal(isMissingFunction(new StellarError('Simulation failed', 'HostError: Error(WasmVm, MissingValue)')), true)
  assert.equal(isMissingFunction(new StellarError('Simulation failed', 'HostError: Error(Storage, ExceededLimit)')), false)
  assert.equal(isMissingFunction(new Error('fetch failed')), false)
})

test('the owner is emailed once per recovery, again for a new one, and again after a failed email', async () => {
  const db = await openDb({ dataDir: mkdtempSync(join(tmpdir(), 'oryne-recovery-')) })
  await db.prepare("insert into wallets (id, owner, name, created_at, owner_kind) values ('W', 'email:owner@example.com', 'Main', 1, 'passkey')").run()
  await db.prepare("insert into wallet_recovery (wallet_id, address, notified) values ('W', 'G', 0)").run()

  let readyAt: number | null = null
  let failing = false
  const sent: string[] = []
  const send = async (_config: unknown, to: string) => {
    if (failing) throw new Error('email is down')
    sent.push(to)
  }
  const chain = {
    network: { token: 'T' },
    pending: async () => (readyAt ? { newOwner: null, newPasskey: 'aa', readyAt, expiresAt: readyAt + 1 } : null),
  }
  const watch = createRecoveryWatch({ network: { name: 'testnet' } } as never, db, chain as never, send as never, chain.pending)

  await watch.checkAll()
  assert.deepEqual(sent, [])
  readyAt = 1000
  await watch.checkAll()
  await watch.checkAll()
  await watch.check('W')
  assert.deepEqual(sent, ['owner@example.com'])
  readyAt = 2000
  failing = true
  await watch.checkAll()
  failing = false
  await watch.checkAll()
  assert.equal(sent.length, 2)
})

test('the email says when, and what to do', () => {
  const email = recoveryEmail('Main', { newOwner: null, newPasskey: 'aa', readyAt: 1_798_000_000, expiresAt: 0 }, true)
  const text = JSON.stringify(email.paragraphs)
  assert.match(text, /UTC/)
  assert.match(text, /cancel it now/)
})
