import { Address, Keypair, nativeToScVal, Operation, xdr } from '@stellar/stellar-sdk'

/**
 * Encoders for the agent-wallet contract (contracts/agent-wallet). Each owner
 * call becomes an invokeContractFunction operation; the caller adds it to a
 * transaction that the owner signs.
 */

export type Policy = {
  /** Contract ID of the token the agent may spend. */
  token: string
  /** Base units (7 decimals). */
  perTx: bigint
  budget: bigint
  windowSecs: number
  /** Unix seconds; 0 = never. */
  expiresAt: number
  /** Addresses the agent may pay. Empty = any. */
  payees: string[]
}

/** The owner's cap on what all agents together may send. */
export type WalletCap = {
  /** Base units (7 decimals). */
  budget: bigint
  windowSecs: number
}

/** The contract's error enum, by number. */
export const contractErrors: Record<number, string> = {
  1: 'UnknownAgent',
  2: 'AgentPaused',
  3: 'AgentExpired',
  4: 'NotATransfer',
  5: 'WrongToken',
  6: 'PayeeNotAllowed',
  7: 'OverPerTxLimit',
  8: 'OverBudget',
  9: 'InvalidAmount',
  10: 'AgentExists',
  11: 'InvalidPolicy',
  12: 'NoPasskey',
  13: 'InvalidPasskeySignature',
  14: 'InvalidExpiry',
  15: 'AgentRemoved',
  16: 'OverWalletCap',
  17: 'NoRecoveryAddress',
  18: 'NoPendingRecovery',
  19: 'RecoveryNotReady',
  20: 'RecoveryExpired',
  21: 'InvalidOwner',
}

/** Errors of the Stellar Asset Contract (the token, e.g. USDC) that a payment can hit. */
export const tokenErrors: Record<number, string> = {
  6: 'AccountMissing',
  8: 'NegativeAmount',
  10: 'InsufficientBalance',
  11: 'BalanceDeauthorized',
  12: 'Overflow',
  13: 'TrustlineMissing',
}

/**
 * Finds "Error(Contract, #8)" in a simulation or submission error and names it.
 *
 * The wallet and the token number their errors separately, so #10 is the
 * wallet's AgentExists but the token's insufficient balance. When the
 * diagnostic log says which contract raised the error, and that contract is
 * the one `transfer` was called on, the error is the token's.
 */
export function contractErrorName(message: string): string | undefined {
  const match = /Error\(Contract, #(\d+)\)/.exec(message)
  if (!match) return undefined
  const code = Number(match[1])
  const raisedBy = /contract:(C[A-Z2-7]{55}), topics:\[error, Error\(Contract, #\d+\)\]/.exec(message)?.[1]
  if (raisedBy && message.includes(`topics:[fn_call, ${raisedBy}, transfer]`)) {
    return tokenErrors[code] ?? `TokenError${code}`
  }
  return contractErrors[code] ?? `ContractError${code}`
}

const sym = (name: string) => xdr.ScVal.scvSymbol(name)

/** A #[contracttype] struct is a map with symbol keys, sorted by key. */
export function struct(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((key) => new xdr.ScMapEntry({ key: sym(key), val: fields[key] })),
  )
}

export const i128 = (value: bigint) => nativeToScVal(value, { type: 'i128' })
export const u64 = (value: number | bigint) => nativeToScVal(BigInt(value), { type: 'u64' })
export const address = (value: string) => new Address(value).toScVal()
export const bytes = (value: Uint8Array) => xdr.ScVal.scvBytes(Buffer.from(value))

/** The 32-byte ed25519 key the contract identifies an agent by. */
export const agentKeyBytes = (agentPublicKey: string) => Keypair.fromPublicKey(agentPublicKey).rawPublicKey()

export function policyScVal(policy: Policy): xdr.ScVal {
  return struct({
    token: address(policy.token),
    per_tx: i128(policy.perTx),
    budget: i128(policy.budget),
    window_secs: u64(policy.windowSecs),
    expires_at: u64(policy.expiresAt),
    payees: xdr.ScVal.scvVec(policy.payees.map(address)),
  })
}

/** A #[contracttype] enum variant with one value: vec[symbol, value]. */
const variant = (name: string, value: xdr.ScVal) => xdr.ScVal.scvVec([sym(name), value])

/** Signature::Agent: what an agent attaches to an authorization entry. */
export function agentSignatureScVal(publicKey: Uint8Array, signature: Uint8Array): xdr.ScVal {
  return variant('Agent', struct({ public_key: bytes(publicKey), signature: bytes(signature) }))
}

/** A WebAuthn assertion, with the signature as 64-byte r||s (low S). */
export type PasskeyAssertion = {
  authenticatorData: Uint8Array
  clientDataJson: Uint8Array
  signature: Uint8Array
}

/** Signature::Passkey (or ::Backup): the owner's passkey, or backup passkey, signing for the wallet. */
export function passkeySignatureScVal(assertion: PasskeyAssertion, key: 'Passkey' | 'Backup' = 'Passkey'): xdr.ScVal {
  if (assertion.signature.length !== 64) throw new Error('Passkey signature must be 64 bytes (r||s)')
  return variant(
    key,
    struct({
      authenticator_data: bytes(assertion.authenticatorData),
      client_data_json: bytes(assertion.clientDataJson),
      signature: bytes(assertion.signature),
    }),
  )
}

/** Who owns a new wallet: an address (e.g. Freighter), or a passkey public key (65 bytes, uncompressed). */
export type WalletOwner = { address: string } | { passkey: Uint8Array }

const call = (wallet: string, fn: string, args: xdr.ScVal[]) =>
  Operation.invokeContractFunction({ contract: wallet, function: fn, args })

const none = xdr.ScVal.scvVoid()

/** Exactly one of a new owner address and a new owner passkey, as the contract takes them. */
const ownerArgs = (owner: WalletOwner) =>
  'address' in owner ? [address(owner.address), none] : [none, bytes(validPasskey(owner.passkey))]

/**
 * Owner calls. The owner must authorize each one (as the transaction source, or via an auth entry).
 * Those after setPasskey only exist on wallets whose `version` is 2 or more.
 */
export const walletOps = {
  addAgent: (wallet: string, agent: string, policy: Policy) =>
    call(wallet, 'add_agent', [bytes(agentKeyBytes(agent)), policyScVal(policy)]),
  setPolicy: (wallet: string, agent: string, policy: Policy) =>
    call(wallet, 'set_policy', [bytes(agentKeyBytes(agent)), policyScVal(policy)]),
  setPaused: (wallet: string, agent: string, paused: boolean) =>
    call(wallet, 'set_paused', [bytes(agentKeyBytes(agent)), xdr.ScVal.scvBool(paused)]),
  removeAgent: (wallet: string, agent: string) => call(wallet, 'remove_agent', [bytes(agentKeyBytes(agent))]),
  approveOnce: (wallet: string, agent: string, payee: string, amount: bigint, expiresAt: number) =>
    call(wallet, 'approve_once', [bytes(agentKeyBytes(agent)), address(payee), i128(amount), u64(expiresAt)]),
  withdraw: (wallet: string, token: string, to: string, amount: bigint) =>
    call(wallet, 'withdraw', [address(token), address(to), i128(amount)]),
  setOwner: (wallet: string, owner: string) => call(wallet, 'set_owner', [address(owner)]),
  setPasskey: (wallet: string, passkey: Uint8Array) => call(wallet, 'set_passkey', [bytes(validPasskey(passkey))]),
  /** Adds, replaces or (null) removes the owner's second passkey. */
  setBackupPasskey: (wallet: string, passkey: Uint8Array | null) =>
    call(wallet, 'set_backup_passkey', [passkey ? bytes(validPasskey(passkey)) : none]),
  /** Sets, replaces or (null) removes the address that may start a change of owner. */
  setRecoveryAddress: (wallet: string, recovery: string | null) =>
    call(wallet, 'set_recovery_address', [recovery ? address(recovery) : none]),
  cancelRecovery: (wallet: string) => call(wallet, 'cancel_recovery', []),
  /** Sets, changes or (null) removes the cap on what all agents together may send of `token`. */
  setWalletCap: (wallet: string, token: string, cap: WalletCap | null) =>
    call(wallet, 'set_wallet_cap', [
      address(token),
      cap ? struct({ budget: i128(cap.budget), window_secs: u64(cap.windowSecs) }) : none,
    ]),
}

/** What the recovery address, and nobody else, can call: a change of owner that takes 7 days. */
export const recoveryOps = {
  start: (wallet: string, newOwner: WalletOwner) => call(wallet, 'start_recovery', ownerArgs(newOwner)),
  complete: (wallet: string) => call(wallet, 'complete_recovery', []),
}

/** Read-only calls, run through simulation. */
export const walletReads = {
  owner: (wallet: string) => call(wallet, 'owner', []),
  passkey: (wallet: string) => call(wallet, 'passkey', []),
  agent: (wallet: string, agent: string) => call(wallet, 'agent', [bytes(agentKeyBytes(agent))]),
  remaining: (wallet: string, agent: string) => call(wallet, 'remaining', [bytes(agentKeyBytes(agent))]),
  // Only on wallets of version 2 and later. Older ones don't even have `version`.
  version: (wallet: string) => call(wallet, 'version', []),
  recovery: (wallet: string) => call(wallet, 'recovery', []),
  pendingRecovery: (wallet: string) => call(wallet, 'pending_recovery', []),
  walletCap: (wallet: string, token: string) => call(wallet, 'wallet_cap', [address(token)]),
  walletRemaining: (wallet: string, token: string) => call(wallet, 'wallet_remaining', [address(token)]),
}

/** Deploys a new wallet for `owner` from the uploaded agent-wallet wasm. */
export function deployWalletOp(deployer: string, wasmHash: Uint8Array, owner: WalletOwner, salt: Uint8Array) {
  return Operation.createCustomContract({
    address: new Address(deployer),
    wasmHash: Buffer.from(wasmHash),
    constructorArgs: ownerArgs(owner),
    salt: Buffer.from(salt),
  })
}

function validPasskey(key: Uint8Array) {
  if (key.length !== 65 || key[0] !== 0x04) throw new Error('Passkey public key must be 65 bytes, uncompressed (0x04…)')
  return key
}

/** token.transfer(from, to, amount) */
export const transferOp = (token: string, from: string, to: string, amount: bigint) =>
  call(token, 'transfer', [address(from), address(to), i128(amount)])

export const balanceOp = (token: string, of: string) => call(token, 'balance', [address(of)])
