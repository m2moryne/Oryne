import { serve } from '@hono/node-server'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { openDb } from './db.ts'
import { createRecoveryWatch } from './recovery.ts'
import { stopGracefully } from './shutdown.ts'
import { connect } from './stellar.ts'
import { createWebhooks } from './webhooks.ts'

const config = loadConfig()
const db = await openDb(config)
console.log(`Database: ${config.databaseUrl ? 'Postgres' : 'SQLite in ' + config.dataDir}`)

console.log(`Connecting to Stellar ${config.network.name}…`)
const chain = await connect(config, db)
console.log(`  sponsor  ${chain.sponsor.publicKey()}`)
console.log(`  token    ${chain.network.token}`)
console.log(`  wallet   wasm ${chain.walletWasmHash.toString('hex')}`)
console.log(`  browsers ${config.corsOrigins.join(', ')}`)

// Local development may point webhooks at http://localhost.
const webhooks = createWebhooks(db, { allowLocal: config.publicUrl.startsWith('http://localhost') })
webhooks.start()
// Tells owners when their recovery address starts to hand their wallet to someone.
const recoveryWatch = createRecoveryWatch(config, db, chain)
recoveryWatch.start()

const server = serve({ fetch: createApp(config, db, chain, webhooks, recoveryWatch).fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(`Oryne API on http://${config.host ?? 'localhost'}:${info.port}`)
})

const stop = stopGracefully(server, () => db.close(), (code) => process.exit(code))
process.on('SIGTERM', () => stop('SIGTERM'))
process.on('SIGINT', () => stop('SIGINT'))
