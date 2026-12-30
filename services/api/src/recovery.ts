import { StellarError, walletReads } from '@oryne/core'
import type { Config } from './config.ts'
import type { Db } from './db.ts'
import { sendEmail, type EmailContent } from './mail.ts'
import type { OwnerKeys } from './passkeys.ts'
import { readContract, type Chain } from './stellar.ts'
import { emailOf } from './wallets.ts'

/**
 * What wallets from version 2 of the contract add: ways back in after a lost passkey, and a cap on all
 * agents together. Everything is read from the wallet itself, never from the database, because the owner and
 * the recovery address can also call the contract without Oryne.
 *
 * Wallets can't be upgraded, so the ones deployed before keep their old code: version 1.
 */

export type PendingRecovery = {
  /** Exactly one of the two. */
  newOwner: string | null
  /** 65 bytes, hex. */
  newPasskey: string | null
  readyAt: number
  expiresAt: number
}

export type WalletRules = {
  version: number
  cap: { budget: bigint; windowSecs: number; remaining: bigint } | null
  recovery: { backupPasskey: string | null; address: string | null; pending: PendingRecovery | null } | null
}

const DAY = 86_400
/** RECOVERY_WINDOW in the contract. */
const RECOVERY_WINDOW = 30 * DAY

const hex = (value: Uint8Array | null | undefined) => (value ? Buffer.from(value).toString('hex') : null)

/** Whether a failed read means the wallet has no such function, rather than that Stellar couldn't be asked. */
export const isMissingFunction = (error: unknown) =>
  error instanceof StellarError && /non-existent contract function|MissingValue/i.test(error.detail)

/** A wallet's code never changes, so its version is only asked once. */
const versions = new Map<string, number>()

/** The version of the contract a wallet runs. Throws when Stellar can't be asked. */
export async function walletVersion(chain: Chain, wallet: string): Promise<number> {
  const known = versions.get(wallet)
  if (known) return known
  let version: number
  try {
    version = Number(await readContract<number>(chain, walletReads.version(wallet)))
  } catch (error) {
    if (!isMissingFunction(error)) throw error
    version = 1
  }
  versions.set(wallet, version)
  return version
}

export async function pendingRecovery(chain: Chain, wallet: string): Promise<PendingRecovery | null> {
  const raw = await readContract<{ new_owner?: string; new_passkey?: Uint8Array; ready_at: bigint } | null | undefined>(
    chain,
    walletReads.pendingRecovery(wallet),
  )
  if (!raw) return null
  const readyAt = Number(raw.ready_at)
  return { newOwner: raw.new_owner ?? null, newPasskey: hex(raw.new_passkey), readyAt, expiresAt: readyAt + RECOVERY_WINDOW }
}

/** The wallet's cap and recovery methods. Throws when Stellar can't be asked. */
export async function walletRules(chain: Chain, wallet: string): Promise<WalletRules> {
  const version = await walletVersion(chain, wallet)
  if (version < 2) return { version, cap: null, recovery: null }
  const token = chain.network.token
  const [recovery, pending, cap, remaining] = await Promise.all([
    readContract<{ backup_passkey?: Uint8Array; address?: string }>(chain, walletReads.recovery(wallet)),
    pendingRecovery(chain, wallet),
    readContract<{ budget: bigint; window_secs: bigint } | null | undefined>(chain, walletReads.walletCap(wallet, token)),
    readContract<bigint | null | undefined>(chain, walletReads.walletRemaining(wallet, token)),
  ])
  return {
    version,
    cap: cap ? { budget: BigInt(cap.budget), windowSecs: Number(cap.window_secs), remaining: BigInt(remaining ?? 0) } : null,
    recovery: { backupPasskey: hex(recovery.backup_passkey), address: recovery.address ?? null, pending },
  }
}

/** The passkeys the wallet accepts right now, as hex. */
export async function ownerKeys(chain: Chain, wallet: string): Promise<OwnerKeys> {
  const version = await walletVersion(chain, wallet)
  const [passkey, recovery] = await Promise.all([
    readContract<Uint8Array | null | undefined>(chain, walletReads.passkey(wallet)),
    version < 2 ? undefined : readContract<{ backup_passkey?: Uint8Array }>(chain, walletReads.recovery(wallet)),
  ])
  return { passkey: hex(passkey), backup: hex(recovery?.backup_passkey) }
}

/**
 * The seven days only help an owner who knows. The recovery address can start without Oryne, so every wallet
 * with one is looked at regularly, and its owner is emailed once about each recovery.
 */
export function createRecoveryWatch(config: Config, db: Db, chain: Chain, send = sendEmail, read = pendingRecovery) {
  type Row = { wallet_id: string; owner: string; name: string; notified: number }

  async function look(row: Row) {
    const pending = await read(chain, row.wallet_id)
    if (!pending || pending.readyAt === Number(row.notified)) return
    const email = await emailOf(db, row.owner)
    // Without an email there is only the notice in the dashboard.
    if (email) await send(config, email, recoveryEmail(row.name, pending, config.network.name === 'mainnet'))
    await db.prepare('update wallet_recovery set notified = ? where wallet_id = ?').run(pending.readyAt, row.wallet_id)
  }

  const select = 'select r.wallet_id, r.notified, w.owner, w.name from wallet_recovery r join wallets w on w.id = r.wallet_id'
  return {
    async check(wallet: string) {
      const row = await db.prepare(`${select} where r.wallet_id = ?`).get<Row>(wallet)
      if (row) await look(row)
    },
    async checkAll() {
      for (const row of await db.prepare(select).all<Row>()) {
        // One wallet that can't be read or emailed is tried again next time, and doesn't hide the rest.
        await look(row).catch((error) => console.error('recovery watch', row.wallet_id, (error as Error).message))
      }
    },
    start(everyMs = 30 * 60_000) {
      const run = () => void this.checkAll().catch((error) => console.error('recovery watch', (error as Error).message))
      run()
      setInterval(run, everyMs).unref()
    },
  }
}

export type RecoveryWatch = ReturnType<typeof createRecoveryWatch>

export function recoveryEmail(wallet: string, pending: PendingRecovery, live: boolean): EmailContent {
  const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(pending.readyAt * 1000))
  return {
    subject: `Someone is recovering your Oryne ${live ? '' : 'test '}wallet`,
    preview: `Cancel before ${date} UTC if this isn’t you.`,
    heading: 'A recovery of your wallet has started',
    paragraphs: [
      ['Your recovery address has started to hand ', { strong: wallet }, ' to a new owner.'],
      ['Nothing changes before ', { strong: `${date} UTC` }, '. After that, your current passkey stops working and the new owner controls the money.'],
      ['If this is you, there is nothing to do. If it isn’t, cancel it now with your passkey, then remove or replace the recovery address.'],
    ],
    button: { label: 'Open your wallet', url: 'https://pay.oryne.org/app/wallet' },
    note: 'You get this email because you own this wallet. Oryne never asks for your passkey or a secret key by email.',
  }
}
