import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import pg from 'pg'

/**
 * The API's own records. The chain is the source of truth for money and
 * mandates; this database indexes it and holds what the chain doesn't:
 * names, sessions, approval requests and the service directory.
 *
 * Two drivers behind one interface: Postgres (e.g. Supabase) when
 * DATABASE_URL is set, so records survive restarts on hosts with no disk;
 * otherwise a SQLite file in the data directory, for local development.
 * Queries use `?` placeholders and SQL both understand.
 */

/** Integer columns hold Unix seconds and counts. Postgres gets bigint so timestamps don't stop in 2038. */
const schema = (int: 'integer' | 'bigint') => `
create table if not exists kv (key text primary key, value text not null);

create table if not exists challenges (
  nonce text primary key, address text not null, message text not null, expires_at ${int} not null
);
create table if not exists sessions (
  token text primary key, address text not null, expires_at ${int} not null
);

create table if not exists wallets (
  id text primary key,            -- contract ID (C…)
  owner text not null,            -- owner address (G… for Freighter, C… for passkey wallets)
  name text not null default 'My wallet',
  tx_hash text, created_at ${int} not null,
  owner_kind text not null default 'account'  -- account | passkey
);
create index if not exists wallets_owner on wallets(owner);

create table if not exists agents (
  public_key text primary key,    -- the agent's session key (G…)
  wallet_id text not null references wallets(id),
  name text not null, kind text not null default 'Other',
  per_tx text not null, budget text not null, window_secs ${int} not null,
  expires_at ${int} not null default 0, payees text not null default '[]',
  status text not null default 'active',   -- active | paused | removed
  created_at ${int} not null,
  app_id text, app_name text               -- set when the agent was connected through an app
);
create index if not exists agents_wallet on agents(wallet_id);

create table if not exists payments (
  id text primary key, wallet_id text not null, agent text, payee text not null,
  amount text not null, asset text not null, resource text,
  status text not null,           -- settled | refused | failed
  reason text, tx_hash text, ledger ${int}, approved_by_owner ${int} not null default 0,
  created_at ${int} not null
);
create index if not exists payments_wallet on payments(wallet_id, created_at desc);

create table if not exists approvals (
  id text primary key, wallet_id text not null, agent text not null,
  payee text not null, amount text not null, description text not null default '',
  resource text, reason text,
  status text not null default 'pending',  -- pending | approved | declined | expired
  tx_hash text, created_at ${int} not null, resolved_at ${int}
);
create index if not exists approvals_wallet on approvals(wallet_id, status);

create table if not exists intents (
  id text primary key, owner text not null, kind text not null,
  data text not null, xdr text not null,
  status text not null default 'pending',  -- pending | submitted | failed
  tx_hash text, error text, created_at ${int} not null,
  mode text not null default 'envelope',   -- envelope (owner signs the transaction) | passkey (owner signs an auth entry)
  auth_entry text, valid_until ${int}
);

-- People who sign in with Google or GitHub. Freighter users are identified by their G… address alone.
create table if not exists users (
  subject text primary key,       -- "google:<id>" or "github:<id>"
  provider text not null, email text, name text, avatar text, created_at ${int} not null
);

-- Sign-in codes sent by email (see email-codes.ts). Only a hash of each code.
create table if not exists email_codes (
  email text primary key, code_hash text not null,
  expires_at ${int} not null, tries ${int} not null default 0, sent_at ${int} not null
);

-- Passkeys that own wallets. The private key never leaves the user's device.
create table if not exists passkeys (
  credential_id text primary key, -- base64url
  subject text not null, wallet_id text, public_key text not null, -- 65-byte uncompressed, hex
  created_at ${int} not null
);

-- Wallets whose owner set a recovery address (recovery.ts), so the owner can be told when it is used.
-- The wallet contract decides everything; this only says which wallets to look at.
create table if not exists wallet_recovery (
  wallet_id text primary key, address text not null,
  notified ${int} not null default 0       -- ready_at of the recovery the owner was last emailed about
);
create index if not exists wallet_recovery_address on wallet_recovery(address);

-- Secret keys for an owner's servers (see api-keys.ts). Only a hash of each key is stored.
create table if not exists api_keys (
  id text primary key, owner text not null, name text not null,
  mode text not null,             -- test | live
  last4 text not null, key_hash text not null unique,
  scopes text not null,           -- JSON list
  created_at ${int} not null, last_used_at ${int}, revoked_at ${int}
);
create index if not exists api_keys_owner on api_keys(owner);

-- Owners' webhook endpoints (see webhooks.ts). The secret signs deliveries, so it's kept.
create table if not exists webhooks (
  id text primary key, owner text not null, url text not null,
  events text not null,           -- JSON list of event types
  secret text not null, created_at ${int} not null, disabled_at ${int}
);
create index if not exists webhooks_owner on webhooks(owner);

-- One row per event per endpoint, with its delivery attempts.
create table if not exists webhook_deliveries (
  id text primary key, webhook_id text not null, owner text not null,
  event text not null, payload text not null,
  status text not null,           -- pending | delivered | failed
  attempts ${int} not null default 0, response_status ${int}, error text,
  next_attempt_at ${int}, created_at ${int} not null, delivered_at ${int}
);
create index if not exists webhook_deliveries_due on webhook_deliveries(status, next_attempt_at);
create index if not exists webhook_deliveries_owner on webhook_deliveries(owner, created_at desc);

-- One row per authenticated API call (see requests.ts). No bodies: they can carry secrets.
create table if not exists requests (
  id text primary key, owner text not null, wallet_id text,
  actor_kind text not null,       -- owner | agent | key
  actor text,                     -- the agent's public key, or the API key's id
  method text not null, path text not null, status ${int} not null, latency_ms ${int} not null,
  error text, user_agent text, created_at ${int} not null
);
create index if not exists requests_owner on requests(owner, created_at desc);

-- What kind of account this is: owner (gives their own agents a wallet) or
-- developer (builds with the API and SDKs). Decides which dashboard they see.
create table if not exists profiles (
  owner text primary key, kind text not null, updated_at ${int} not null
);

-- Teammates invited to an account (see team.ts). account is the owner's sign-in subject.
create table if not exists members (
  id text primary key, account text not null, email text not null,
  role text not null,             -- admin | developer | viewer
  status text not null,           -- invited | active
  subject text,                   -- the teammate's own sign-in subject, once accepted
  invited_by text not null, created_at ${int} not null, accepted_at ${int},
  unique (account, email)
);
create index if not exists members_subject on members(subject);

-- Money into and out of wallets: card top-ups, test USDC and withdrawals.
create table if not exists funds (
  id text primary key, wallet_id text not null, owner text not null,
  kind text not null,             -- card | test | withdrawal
  amount text not null,           -- USDC base units
  status text not null,           -- pending | crediting | completed | failed | review
  reference text unique,          -- the card payment's Paystack reference
  charge_amount ${int}, charge_currency text,  -- what the card was charged, in the currency's subunit
  counterparty text,              -- where a withdrawal went
  tx_hash text, error text, claim text,
  created_at ${int} not null, completed_at ${int}
);
create index if not exists funds_wallet on funds(wallet_id, created_at desc);

-- Who may create a wallet while LIVE_ACCESS is invite (see wallets.ts). A row is
-- either an account asking for access (subject) or an email the admin let in.
create table if not exists access (
  id text primary key,
  subject text,                   -- the account's sign-in subject, when they asked themselves
  email text,                     -- lower-cased; matches any sign-in with this email
  note text,                      -- what they plan to build, from the request
  status text not null,           -- requested | approved | declined
  no_deposit integer not null default 0,  -- 1: may create a wallet without the activation top-up
  created_at ${int} not null, decided_at ${int}
);
create index if not exists access_subject on access(subject);
create index if not exists access_email on access(email);

-- A first wallet paid for by card before it is deployed (ACTIVATION_USDC, see funding.ts).
create table if not exists activations (
  reference text primary key,     -- the Paystack reference
  owner text not null, email text not null,
  request text not null,          -- the wallet request (name, kind, passkey) as JSON
  amount text not null,           -- USDC base units sent to the new wallet
  charge_amount ${int} not null, charge_currency text not null,
  status text not null,           -- pending | deploying | completed | failed | review
  wallet_id text, error text, claim text,
  created_at ${int} not null, completed_at ${int}
);
create index if not exists activations_owner on activations(owner, created_at desc);

create table if not exists services (
  id text primary key, name text not null, description text not null default '',
  category text not null default 'Other', url text not null, pay_to text not null,
  price text not null, unit text not null default 'call', owner text,
  created_at ${int} not null
);

-- Apps that let their users connect an Oryne wallet; see apps.ts.
create table if not exists apps (
  id text primary key, owner text not null, name text not null,
  description text not null default '', website text not null default '',
  redirect_uris text not null default '[]', created_at ${int} not null,
  verify_token text, verified_host text, verified_at ${int}   -- proof the developer controls the website
);
create index if not exists apps_owner on apps(owner, created_at desc);

-- The community (community.ts): topics, replies and reports.
create table if not exists community_topics (
  id text primary key, author text not null, category text not null,
  title text not null, body text not null,
  created_at ${int} not null, last_activity ${int} not null,
  replies ${int} not null default 0, views ${int} not null default 0,
  pinned ${int} not null default 0, locked ${int} not null default 0, deleted ${int} not null default 0,
  -- Bounties only: what a winner gets, how many win, when entries close, and its own rules.
  reward text, winners ${int}, closes_at ${int}, rules text
);
create index if not exists community_topics_list on community_topics(category, pinned desc, last_activity desc);
create table if not exists community_replies (
  id text primary key, topic text not null, author text not null, body text not null,
  created_at ${int} not null, deleted ${int} not null default 0
);
create index if not exists community_replies_topic on community_replies(topic, created_at);
-- People who sign in to the admin site with an email and a password (admin.ts). Only a hash of the password is kept.
create table if not exists admins (
  email text primary key, password_hash text not null, role text not null default 'admin',
  must_change ${int} not null default 0, created_at ${int} not null
);
create table if not exists admin_sessions (
  token_hash text primary key, email text not null, expires_at ${int} not null
);

-- Who moderates the community, added in the admin site. An email, or a subject such as google:123.
create table if not exists community_moderators (
  who text primary key, added_at ${int} not null
);
create table if not exists community_reports (
  id text primary key, kind text not null, target text not null, reporter text not null,
  reason text not null, created_at ${int} not null
);
`

/**
 * SQLite files from before these columns were in the schema. Postgres
 * databases start with the full schema; later additions go here with
 * `add column if not exists` for Postgres.
 */
const sqliteAdditions = [
  "alter table wallets add column owner_kind text not null default 'account'",
  "alter table intents add column mode text not null default 'envelope'",
  'alter table intents add column auth_entry text',
  'alter table intents add column valid_until integer',
  'alter table access add column no_deposit integer not null default 0',
  'alter table agents add column app_id text',
  'alter table agents add column app_name text',
  'alter table apps add column verify_token text',
  'alter table apps add column verified_host text',
  'alter table apps add column verified_at integer',
  'alter table community_topics add column views integer not null default 0',
  'alter table community_topics add column reward text',
  'alter table community_topics add column winners integer',
  'alter table community_topics add column closes_at integer',
  'alter table community_topics add column rules text',
]

/** Columns added after a table first shipped, for Postgres databases that already have it. */
const postgresAdditions = [
  'alter table access add column if not exists no_deposit integer not null default 0',
  'alter table agents add column if not exists app_id text',
  'alter table agents add column if not exists app_name text',
  'alter table apps add column if not exists verify_token text',
  'alter table apps add column if not exists verified_host text',
  'alter table apps add column if not exists verified_at bigint',
  'alter table community_topics add column if not exists views bigint not null default 0',
  'alter table community_topics add column if not exists reward text',
  'alter table community_topics add column if not exists winners bigint',
  'alter table community_topics add column if not exists closes_at bigint',
  'alter table community_topics add column if not exists rules text',
]

type Param = string | number | bigint | null | undefined | Uint8Array

export type Statement = {
  get<T = Record<string, any>>(...params: Param[]): Promise<T | undefined>
  all<T = Record<string, any>>(...params: Param[]): Promise<T[]>
  run(...params: Param[]): Promise<void>
}

export type Db = {
  prepare(sql: string): Statement
  close(): Promise<void>
}

const clean = (params: Param[]) => params.map((param) => (param === undefined ? null : param))

function openSqlite(dataDir: string): Db {
  mkdirSync(dataDir, { recursive: true })
  const db = new DatabaseSync(join(dataDir, 'oryne.db'))
  db.exec('pragma journal_mode = wal; pragma foreign_keys = on;')
  db.exec(schema('integer'))
  for (const statement of sqliteAdditions) {
    try {
      db.exec(statement)
    } catch {
      // Column already there.
    }
  }
  return {
    prepare(sql) {
      const statement = db.prepare(sql)
      return {
        get: async (...params) => statement.get(...(clean(params) as never[])) as never,
        all: async (...params) => statement.all(...(clean(params) as never[])) as never,
        run: async (...params) => {
          statement.run(...(clean(params) as never[]))
        },
      }
    },
    close: async () => db.close(),
  }
}

/** `?` → `$1, $2, …`, skipping anything inside single quotes. */
function numbered(sql: string) {
  let index = 0
  let quoted = false
  let out = ''
  for (const char of sql) {
    if (char === "'") quoted = !quoted
    out += char === '?' && !quoted ? `$${++index}` : char
  }
  return out
}

// bigint columns come back as JavaScript numbers, like SQLite's integers.
pg.types.setTypeParser(pg.types.builtins.INT8, (value) => Number(value))

async function openPostgres(url: string): Promise<Db> {
  try {
    new URL(url)
  } catch {
    // Usually a password with / @ # & ? or % in it, which a URL can't hold as is.
    throw new Error(
      'DATABASE_URL is not a valid URL. If the database password has symbols like / @ # & ? or %, ' +
        'reset it to letters and numbers only, or percent-encode them (/ is %2F, & is %26, @ is %40).',
    )
  }
  const pool = new pg.Pool({
    connectionString: url,
    max: 5,
    // Hosted Postgres (Supabase and others) needs TLS; local servers usually don't offer it.
    ssl: /@(localhost|127\.0\.0\.1)[:/]/.test(url) ? undefined : { rejectUnauthorized: false },
  })
  pool.on('error', (error) => console.error('Postgres connection error:', error.message))
  await pool.query(schema('bigint'))
  for (const statement of postgresAdditions) await pool.query(statement)

  const query = async (sql: string, params: Param[]) =>
    (await pool.query(numbered(sql), clean(params))).rows
  return {
    prepare(sql) {
      return {
        get: async (...params) => (await query(sql, params))[0] as never,
        all: async (...params) => (await query(sql, params)) as never,
        run: async (...params) => {
          await query(sql, params)
        },
      }
    },
    close: () => pool.end(),
  }
}

export async function openDb(options: { dataDir: string; databaseUrl?: string }): Promise<Db> {
  return options.databaseUrl ? openPostgres(options.databaseUrl) : openSqlite(options.dataDir)
}

export const now = () => Math.floor(Date.now() / 1000)

export async function getKv(db: Db, key: string): Promise<string | undefined> {
  return (await db.prepare('select value from kv where key = ?').get<{ value: string }>(key))?.value
}

export async function setKv(db: Db, key: string, value: string) {
  await db
    .prepare('insert into kv (key, value) values (?, ?) on conflict(key) do update set value = excluded.value')
    .run(key, value)
}

/** Adds to a counter kept in kv, in one statement, so simultaneous adds are never lost. */
export async function addKv(db: Db, key: string, amount: bigint) {
  await db
    .prepare(
      `insert into kv (key, value) values (?, ?)
       on conflict(key) do update set value = cast(cast(kv.value as bigint) + cast(excluded.value as bigint) as text)`,
    )
    .run(key, amount.toString())
}

export const newId = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`
