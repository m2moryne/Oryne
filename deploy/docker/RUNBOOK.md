# Runbook: opening mainnet, and what to do when something is wrong

Commands run on the server in `/opt/oryne/deploy/docker` unless they say otherwise.

## Opening mainnet to everyone

From any computer with the repository, this shows what is still missing. It only reads:

```sh
node scripts/mainnet-check.ts
```

Do these in order. The last step is the only one that lets people in.

1. **Audit first.** Pin the exact build that was audited (step 3). Changing the contract afterwards means
   auditing again, so decide before the audit whether wallets should be upgradable: today they are not, and
   a flaw found later can only be fixed by each owner moving to a new wallet.
2. **Fund the sponsor.** It pays every network fee. Send XLM to the `sponsor` address in
   `https://apiv1.oryne.org/v1/info`. Uploading a contract build cost 20.7 XLM last time.
3. **Update the wallet contract.** New mainnet wallets still use the October build, which has a known flaw:
   an owner's approval can be used up by a smaller payment to the same service.
   ```sh
   sudo docker compose exec api-mainnet node scripts/upload-wallet-wasm.ts            # shows the cost, changes nothing
   sudo docker compose exec api-mainnet node scripts/upload-wallet-wasm.ts --confirm  # uploads it
   sudo nano env/api-mainnet.env                                                      # WALLET_WASM_HASH=<what it printed>
   ```
   Wallets created before this keep the old code. Ask their owners to make a new wallet and move their USDC.
4. **Set these** in `env/api-mainnet.env`:

   | Setting | Value | Why |
   |---|---|---|
   | `CHANNEL_ACCOUNTS` | `10`, more later | Payments settled at once. Without it the platform settles one at a time |
   | `CHANNEL_FUND_XLM` | `3` | What each channel account holds; 1 XLM of it is locked by Stellar |
   | `SPONSOR_DAILY_XLM` | payments a day × cost of one | At the cap **all** payments stop until midnight UTC |
   | `STELLAR_RPC_URL` | a paid provider | The public endpoint has no guarantees |
   | `ACTIVATION_USDC` | `5` | With card payments on, a first wallet starts with a deposit, which stops mass sign-ups |

   Then `sudo docker compose up -d`, and check `https://apiv1.oryne.org/v1/ready` answers `"ready":true`.
5. **Turn on backups** (below) and restore one.
6. **Make one real payment** of a cent, then read its fee on stellar.expert. No agent has paid on mainnet yet,
   so the cost of a payment is still an estimate. Set `SPONSOR_DAILY_XLM` from the real number.
7. **Open:** `LIVE_ACCESS=open`, then `sudo docker compose up -d`. To close again, set `invite`.

## Something is wrong with payments

**Stop it first, then look.** In the admin site: System, Emergency stop, "Stop…" next to Agent payments. It
takes a few seconds and needs no deploy. Owners can still pause agents and withdraw. It stops Oryne from
settling; it can't freeze anyone's wallet, because the wallets belong to their owners.

If the admin site is down as well: `sudo docker compose stop api-mainnet`.

| What you see | Likely cause | Do |
|---|---|---|
| `/v1/ready` says `sponsorFees: false` | Today's fee cap is used up | Look for one wallet or service making most payments; then raise `SPONSOR_DAILY_XLM` |
| `/v1/ready` says `stellar: false` | The RPC provider is down | Point `STELLAR_RPC_URL` at another one, `sudo docker compose up -d` |
| `/v1/ready` says `database: false` | The database is down or out of connections | Check the provider's status page |
| Payments are slow, nothing fails | More payments than channels | Raise `CHANNEL_ACCOUNTS`; admin, System shows how many are waiting |
| Many 429 answers | A client over the per-address limits | If it's a real customer, raise `RATE_LIMIT_SCALE` (2 doubles every limit) |
| Monitor: sponsor XLM low | Fees are using it up | Send XLM to the sponsor address |

## Backups

```sh
sudo ./backup.sh                                                   # once, by hand: do this first
sudo cp systemd/oryne-backup.* /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now oryne-backup.timer
journalctl -u oryne-backup -n 50                                   # how last night went
```

Files are in `/var/backups/oryne`, 14 days of them. **Copy them off the server too**, or they are lost with it:
see `ORYNE_BACKUP_COMMAND` at the top of `backup.sh`.

What a lost database would mean: wallets and money are on Stellar and stay safe, but the link between people
and their wallets, agent names, payment history and API keys would be gone.

**Restore** (practise it once before opening, into a spare database):

```sh
# Postgres: into an empty database
gunzip -c api-mainnet-….sql.gz | sudo docker run -i --rm postgres:17-alpine psql "postgres://…the empty database…"
# then point DATABASE_URL at it and: sudo docker compose up -d api-mainnet

# SQLite: replaces the current file, so keep a copy of that first
sudo docker compose stop api-testnet
gunzip -c api-testnet-….db.gz | sudo docker run -i --rm -v oryne_api-testnet-data:/data node:22-bookworm-slim \
  sh -c 'cp /data/oryne.db /data/oryne.db.before && rm -f /data/oryne.db-wal /data/oryne.db-shm && cat > /data/oryne.db && chown node:node /data/oryne.db'
sudo docker compose start api-testnet
```

## A key has leaked

| Key | What someone could do | Do |
|---|---|---|
| `SPONSOR_SECRET` | Spend our XLM. Not customers' money | Move the XLM to a new account, set the new secret, restart. Channel accounts are derived from it, so new ones are made |
| `TREASURY_SECRET` | Take the USDC meant for card top-ups | Move the USDC out at once, then set a new secret |
| `PAYSTACK_SECRET_KEY` | See and refund card payments | Roll it in Paystack, then in the env file |
| An admin's password | Read every account | Admin, Admins: remove them. That ends their sessions |
| A customer's agent key | Spend within that agent's limits | The owner pauses or removes the agent in their dashboard |
