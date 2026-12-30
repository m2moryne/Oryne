#!/usr/bin/env bash
# Backs up the Oryne APIs' databases on this server. Run nightly by systemd/oryne-backup.timer; by hand:
#
#   sudo /opt/oryne/deploy/docker/backup.sh
#
# Each running API is asked which database it uses: Postgres is dumped with pg_dump, SQLite is copied while
# it runs (VACUUM INTO, a consistent copy). Files go to /var/backups/oryne, readable by root only, and are
# kept 14 days. They can hold secrets (webhook signing keys, and on testnet the sponsor's key).
#
# A backup on the same server is lost with the server. Set ORYNE_BACKUP_COMMAND in /etc/oryne-backup.env to
# copy each file elsewhere; it is run with the file as its last argument, e.g.
#   ORYNE_BACKUP_COMMAND="rclone copy --config /root/rclone.conf"  with ORYNE_BACKUP_TARGET="remote:oryne"
#
# How to restore: RUNBOOK.md.
set -euo pipefail
cd "$(dirname "$0")"
umask 077

DIR=${ORYNE_BACKUP_DIR:-/var/backups/oryne}
KEEP_DAYS=${ORYNE_BACKUP_KEEP_DAYS:-14}
PG_IMAGE=${ORYNE_PG_IMAGE:-postgres:17-alpine}
COMPOSE=(docker compose)
mkdir -p "$DIR"
stamp=$(date -u +%Y%m%dT%H%M%SZ)
failed=0

keep() {
  local file=$1
  # An empty or broken archive is worse than none: it looks like a backup.
  if ! gzip -t "$file" || [[ $(gzip -dc "$file" | head -c 1000 | wc -c) -lt 100 ]]; then
    echo "✗ $file is empty or damaged"; rm -f "$file"; return 1
  fi
  echo "✓ $file ($(du -h "$file" | cut -f1))"
  if [[ -n ${ORYNE_BACKUP_COMMAND:-} ]]; then
    # shellcheck disable=SC2086
    $ORYNE_BACKUP_COMMAND "$file" ${ORYNE_BACKUP_TARGET:-} && echo "  copied off this server"
  fi
}

backup() {
  local service=$1 container file
  container=$("${COMPOSE[@]}" ps -q "$service" 2>/dev/null || true)
  [[ -n $container ]] || { echo "· $service is not running here"; return 0; }
  if docker exec "$container" sh -c '[ -n "$DATABASE_URL" ]'; then
    file="$DIR/$service-$stamp.sql.gz"
    # The address reaches pg_dump through the environment, never a command line others can see.
    docker exec "$container" sh -c 'printf "DATABASE_URL=%s\n" "$DATABASE_URL"' > "$DIR/.pg.env"
    docker run --rm --env-file "$DIR/.pg.env" "$PG_IMAGE" sh -c 'pg_dump --no-owner --no-privileges --schema=public "$DATABASE_URL"' | gzip > "$file" || { rm -f "$file"; return 1; }
    rm -f "$DIR/.pg.env"
  else
    file="$DIR/$service-$stamp.db.gz"
    docker exec "$container" node -e '
      const { DatabaseSync } = require("node:sqlite"); const { rmSync } = require("node:fs")
      rmSync("/tmp/oryne-backup.db", { force: true })
      new DatabaseSync((process.env.ORYNE_DATA_DIR ?? "/data") + "/oryne.db").exec("vacuum into \x27/tmp/oryne-backup.db\x27")' 2>/dev/null || return 1
    docker exec "$container" cat /tmp/oryne-backup.db | gzip > "$file" || { rm -f "$file"; return 1; }
    docker exec "$container" rm -f /tmp/oryne-backup.db
  fi
  keep "$file"
}

trap 'rm -f "$DIR/.pg.env"' EXIT
for service in api-mainnet api-testnet; do
  # One failing must not stop the other from being backed up. (Inside `||` bash ignores set -e, so backup()
  # checks each step itself: half a dump must never pass for a backup.)
  backup "$service" || { echo "✗ $service was NOT backed up"; failed=1; }
done
find "$DIR" -name '*.gz' -mtime +"$KEEP_DAYS" -delete
exit $failed
