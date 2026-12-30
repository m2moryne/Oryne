# Oryne with Docker

The testnet and mainnet APIs, the demo merchant and the website, on one server,
behind the server's own nginx, redeployed automatically when `master` changes.

Run **exactly one API per network**: never run a second copy of a network
elsewhere with the same keys, or transactions fail and webhooks go out twice.
Never edit or commit in the server's checkout either; settings live in the
gitignored `env/` files, so `master` always fast-forwards.

| Service | Container port (127.0.0.1) | Public address |
|---|---|---|
| `api-testnet` | 8787 | `https://testnet-apiv1.oryne.org` |
| `demo-merchant` | 8788 | `https://demo.oryne.org` |
| `api-mainnet` | 8789 | `https://apiv1.oryne.org` (only with the `mainnet` profile) |
| `web` | 8790 | not yet: `pay.oryne.org` stays on Vercel (oryne.org is now the company site) |

| File | What it is |
|---|---|
| `Dockerfile` | One image for the APIs and the merchant (`server`), one for the website (`web`) |
| `compose.yml` | The four services, local-only ports, health checks, data volumes |
| `env.example` | Becomes `.env`: compose settings and the website's API addresses |
| `env/*.env` | Each service's settings, from `deploy/env/*.env.example` (gitignored) |
| `oryne.nginx.conf` | The server's nginx in front, for `/etc/nginx/conf.d/` |
| `autodeploy.sh`, `systemd/` | Redeploys within a minute of a push to `master` |

## Setting up the server

Needs Docker with Compose, nginx, certbot and git.

```sh
sudo git clone https://github.com/m2moryne/Oryne.git /opt/oryne
cd /opt/oryne/deploy/docker

# Settings. HOST, PORT and ORYNE_DATA_DIR are set by compose.yml, so the
# templates' values for them don't matter here.
sudo install -d -m 700 env
for f in api-testnet api-mainnet demo-merchant; do
  sudo install -m 600 ../env/$f.env.example env/$f.env
done
sudo cp env.example .env
sudo nano env/api-testnet.env        # and the others

# First start
sudo docker compose up -d --build
sudo docker compose ps               # all "healthy" after a minute or two

# nginx and HTTPS
sudo cp oryne.nginx.conf /etc/nginx/conf.d/oryne.conf
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d testnet-apiv1.oryne.org -d apiv1.oryne.org -d demo.oryne.org

# Automatic deploys
sudo chmod +x autodeploy.sh
sudo cp systemd/oryne-autodeploy.* /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now oryne-autodeploy.timer
```

**Mainnet** (real money): fill in `env/api-mainnet.env`, set
`COMPOSE_PROFILES=mainnet` in `.env`, then `sudo docker compose up -d`.

## Everyday

| To | Run (in `/opt/oryne/deploy/docker`) |
|---|---|
| See what's running | `sudo docker compose ps` |
| Follow a service's logs | `sudo docker compose logs -f api-testnet` |
| See the deploys | `journalctl -u oryne-autodeploy -n 100` |
| See which commit is live | `curl -s https://testnet-apiv1.oryne.org/v1/info` → `build.commit` |
| Deploy now, without waiting | `sudo ./autodeploy.sh --force` |
| Apply a changed env file | `sudo docker compose up -d` (recreates what changed) |
| Pause automatic deploys | `sudo systemctl stop oryne-autodeploy.timer` |
| Roll back | stop the timer, `sudo git checkout <commit>`, `sudo docker compose up -d --build` |

A push to `master` is live within about a minute plus the build, **once its
checks pass**. Every push runs `.github/workflows/ci.yml` (TypeScript, the API,
the web build, Python, Go and the other SDKs). The server reads the result of its
`ci-passed` job from GitHub and deploys only a green commit: while CI is running
it waits, and if CI fails it deploys nothing and says so in the log. If GitHub
can't be reached it waits rather than deploy unchecked. `./autodeploy.sh --force`
(or `ORYNE_SKIP_CI_GATE=1`) skips the check, for an emergency.

The repository is public, so no token is needed, but GitHub allows only 60 anonymous
requests an hour per address. For a busy day, put a read-only token (a fine-grained one
with read access to the repository) in `/etc/oryne-autodeploy.env`:

```
ORYNE_GITHUB_TOKEN=github_pat_...
```

If the build fails, nothing running is touched; if a service doesn't come up
healthy, the log says which and shows its last lines. A failed commit isn't
retried until the next push.

To make GitHub itself refuse a red merge, turn on branch protection for `master`
and require the `ci-passed` check.

## Backups, incidents and opening mainnet

See [`RUNBOOK.md`](RUNBOOK.md): the steps to open mainnet, the emergency stop, nightly backups
(`backup.sh`), restoring one, and what to do when a key leaks.

## Monitoring

`.github/workflows/monitor.yml` checks from outside every 10 minutes
([`scripts/monitor.ts`](../../scripts/monitor.ts)): both APIs, the demo merchant's
payment challenge, the website, whether each API can take payments (`/v1/ready`), each sponsor's XLM (they pay every network fee;
it warns below 1,000 on testnet and 15 on mainnet) and whether the APIs run the
latest `master` 30 minutes after a push. A run fails when a check starts failing,
and hourly while it stays down; GitHub emails failed scheduled runs to whoever
last changed the schedule. For Slack or Discord as well, add a repository
secret `ALERT_WEBHOOK_URL`. Run it by hand with `node scripts/monitor.ts`.

The APIs' data directory (used for the downloaded contract build, and for
SQLite when there's no `DATABASE_URL`) is a Docker volume per network, so it
survives rebuilds.
