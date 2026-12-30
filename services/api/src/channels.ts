import { createHash } from 'node:crypto'
import { inclusionFee, submitSigned, type NetworkConfig } from '@oryne/core'
import { Asset, Keypair, Operation, TransactionBuilder, xdr, type rpc } from '@stellar/stellar-sdk'

/**
 * Channel accounts: what lets Oryne settle many payments at once.
 *
 * A Stellar account can have one transaction in flight at a time (each uses the next sequence number), and a
 * transaction takes about a ledger (5 s) to land. With only the sponsor account signing, the whole platform
 * settles roughly one payment per ledger. Channels are extra accounts the sponsor funds: each settles its own
 * payments in turn, so N channels settle about N payments per ledger.
 *
 * Their keys are derived from the sponsor's secret, so nothing new has to be stored or backed up. They only
 * pay fees and supply sequence numbers: they never hold or move anyone's money. Off by default
 * (CHANNEL_ACCOUNTS=0): then everything runs through the sponsor, one at a time, as before.
 */

export type Channels = {
  /** Runs `task` with the least busy channel as the transaction source (the sponsor when there are none). */
  run<T>(task: (source: Keypair) => Promise<T>): Promise<T>
  /** Creates the missing channel accounts and tops up low ones. Safe to call again. */
  maintain(): Promise<void>
  /** How many channels can be used now, and how many payments each is working on. */
  status(): { count: number; busy: number[] }
}

type Options = {
  rpc: rpc.Server
  network: NetworkConfig
  sponsor: Keypair
  /** The sponsor's queue: funding the channels is a sponsor transaction like any other. */
  serial: <T>(task: () => Promise<T>) => Promise<T>
  count: number
  /** XLM each channel holds after a top-up. It needs the 1 XLM reserve plus fees. */
  fundXlm: number
}

/** The channel keys for a sponsor: always the same ones, so a restart finds its channels. */
export function channelKeys(sponsor: Keypair, count: number) {
  return Array.from({ length: count }, (_, index) =>
    Keypair.fromRawEd25519Seed(createHash('sha256').update(`oryne-channel:${index}:${sponsor.secret()}`).digest()),
  )
}

const STROOPS = 10_000_000
/** What Stellar keeps locked in every account. */
const RESERVE_XLM = 1

export function createChannels(options: Options): Channels {
  const { rpc: server, network, sponsor, serial, count, fundXlm } = options
  const keys = count > 0 ? channelKeys(sponsor, count) : []
  const queues: Array<Promise<unknown>> = keys.map(() => Promise.resolve())
  const busy: number[] = keys.map(() => 0)
  // Only channels known to exist with XLM for fees are used, so a sponsor that can't fund them yet costs
  // speed, never payments.
  const usable: boolean[] = keys.map(() => false)
  // A channel below this is topped up (its 1 XLM reserve is not spendable).
  const floorXlm = Math.min(fundXlm * 0.6, 2)

  /** An account's XLM balance, or null if it doesn't exist yet. */
  async function balanceOf(publicKey: string) {
    const key = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(publicKey).xdrAccountId() }))
    const response = await server.getLedgerEntries(key)
    const entry = response.entries[0]
    if (!entry) return null
    return Number((entry.val as unknown as { account(): { balance(): { toString(): string } } }).account().balance().toString()) / STROOPS
  }

  async function submit(operations: xdr.Operation[]) {
    const [account, fee] = await Promise.all([server.getAccount(sponsor.publicKey()), inclusionFee(server)])
    const builder = new TransactionBuilder(account, { fee: String(Number(fee) * operations.length), networkPassphrase: network.networkPassphrase })
    for (const operation of operations) builder.addOperation(operation)
    const tx = builder.setTimeout(90).build()
    tx.sign(sponsor)
    return submitSigned(server, tx)
  }

  async function maintain() {
    if (keys.length === 0) return
    const missing: Keypair[] = []
    const low: Keypair[] = []
    for (const [index, key] of keys.entries()) {
      const balance = await balanceOf(key.publicKey())
      usable[index] = balance !== null && balance >= RESERVE_XLM + 0.2
      if (balance === null) missing.push(key)
      else if (balance < floorXlm) low.push(key)
    }
    const operations = [
      ...missing.map((key) => Operation.createAccount({ destination: key.publicKey(), startingBalance: fundXlm.toFixed(7) })),
      ...low.map((key) => Operation.payment({ destination: key.publicKey(), asset: Asset.native(), amount: fundXlm.toFixed(7) })),
    ]
    // Fifty operations fit in one transaction.
    for (let at = 0; at < operations.length; at += 50) await serial(() => submit(operations.slice(at, at + 50)))
    for (const key of [...missing, ...low]) usable[keys.indexOf(key)] = true
  }

  return {
    async run(task) {
      if (!usable.includes(true)) return serial(() => task(sponsor))
      // The channel with the least waiting, so a slow payment doesn't hold up the rest.
      let best = usable.indexOf(true)
      for (let index = 0; index < keys.length; index++) if (usable[index] && busy[index] < busy[best]) best = index
      busy[best]++
      const result = queues[best].then(
        () => task(keys[best]),
        () => task(keys[best]),
      )
      queues[best] = result.catch(() => undefined).finally(() => {
        busy[best]--
      })
      return result
    },
    maintain,
    status: () => ({ count: usable.filter(Boolean).length, busy: [...busy] }),
  }
}
