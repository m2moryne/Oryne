/**
 * Puts a new build of the agent-wallet contract on the network, for new wallets to be created from. Wallets
 * that exist keep the code they have.
 *
 *   node scripts/upload-wallet-wasm.ts              says what would happen and what it costs; changes nothing
 *   node scripts/upload-wallet-wasm.ts --confirm    uploads it (real XLM on mainnet) and prints the setting
 *
 * On the server: sudo docker compose exec api-mainnet node scripts/upload-wallet-wasm.ts
 *
 * Uses the API's own settings (ORYNE_NETWORK, SPONSOR_SECRET, WALLET_WASM). Uploading alone changes nothing
 * for anyone: new wallets use the build only once WALLET_WASM_HASH is set to it and the API is restarted.
 */
import { buildTx, prepare, server, submitSigned } from '@oryne/core'
import { hash, Keypair, Operation, xdr } from '@stellar/stellar-sdk'
import { loadConfig } from '../src/config.ts'

const config = loadConfig()
if (!config.sponsorSecret) throw new Error('SPONSOR_SECRET is needed: run this where the API runs')
const sponsor = Keypair.fromSecret(config.sponsorSecret)
const rpc = server(config.network)
const response = await fetch(config.walletWasm)
if (!response.ok) throw new Error(`Could not download ${config.walletWasm}: ${response.status}`)
const wasm = Buffer.from(await response.arrayBuffer())
const wasmHash = Buffer.from(hash(wasm)).toString('hex')

console.log(`Network      ${config.network.name}`)
console.log(`Build        ${wasmHash} (${wasm.length} bytes)`)
console.log(`In use now   ${config.walletWasmHash ?? 'whatever the API uploaded first (WALLET_WASM_HASH is not set)'}`)

const key = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHash, 'hex') as never }))
const found = await rpc.getLedgerEntries(key)
const setting = `\nTo use it for new wallets, set this for the API and restart it:\n  WALLET_WASM_HASH=${wasmHash}`
if (found.entries.length > 0) {
  console.log('Already on the network, nothing to upload.')
  console.log(setting)
} else {
  const prepared = await prepare(rpc, await buildTx(rpc, config.network, sponsor.publicKey(), Operation.uploadContractWasm({ wasm })))
  console.log(`Costs        up to ${(Number(prepared.fee) / 1e7).toFixed(2)} XLM, from ${sponsor.publicKey()}`)
  if (!process.argv.includes('--confirm')) {
    console.log('\nNothing was changed. Run it again with --confirm to upload.')
  } else {
    prepared.sign(sponsor)
    const result = await submitSigned(rpc, prepared)
    console.log(`Uploaded     for ${Number(result.feeCharged) / 1e7} XLM, transaction ${result.hash}`)
    console.log(setting)
  }
}
