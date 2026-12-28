#!/usr/bin/env bash
# Deploys the latest master when it changes. Run every minute by
# oryne-autodeploy.timer; safe to run by hand too:
#
#   sudo /opt/oryne/deploy/docker/autodeploy.sh          # only if master moved
#   sudo /opt/oryne/deploy/docker/autodeploy.sh --force  # rebuild and restart anyway
#
# Only deploys a commit whose CI run passed: the "ci-passed" check from
# .github/workflows/ci.yml, read from GitHub's public API. Still running: wait
# for the next tick. Failed: don't deploy, and say so once. GitHub unreachable:
# don't deploy blind. Set ORYNE_SKIP_CI_GATE=1 (or pass --force) to deploy
# without it, for an emergency.
#
# Builds the images first: if the build fails, the running containers are left
# alone. Then recreates only the containers whose image changed and waits for
# each to report healthy. A commit that failed isn't retried every minute; the
# next push (or --force) tries again.
set -euo pipefail

REPO=${ORYNE_REPO:-/opt/oryne}
STATE=/var/lib/oryne-autodeploy
COMPOSE=(docker compose --project-directory "$REPO/deploy/docker" -f "$REPO/deploy/docker/compose.yml")

mkdir -p "$STATE"
# One deploy at a time: a slow build must not overlap the next timer tick.
exec 9>"$STATE/lock"
flock -n 9 || { echo "Another deploy is running"; exit 0; }

cd "$REPO"
git fetch --quiet origin master
target=$(git rev-parse origin/master)
deployed=$(cat "$STATE/deployed" 2>/dev/null || true)
failed=$(cat "$STATE/failed" 2>/dev/null || true)

if [[ ${1:-} != --force ]]; then
  [[ $target == "$deployed" ]] && exit 0
  [[ $target == "$failed" ]] && exit 0
fi

REPO_SLUG=${ORYNE_GITHUB_REPO:-m2moryne/Oryne}

# Prints "success", "failure", "pending" or "unknown" for the commit's ci-passed check.
ci_state() {
  local answer run conclusion
  answer=$(curl -fsS --max-time 20 \
    -H 'Accept: application/vnd.github+json' \
    ${ORYNE_GITHUB_TOKEN:+-H "Authorization: Bearer $ORYNE_GITHUB_TOKEN"} \
    "https://api.github.com/repos/$REPO_SLUG/commits/$1/check-runs?check_name=ci-passed&per_page=1") || { echo unknown; return; }
  # The newest run of the check comes first, so a rerun replaces an earlier failure.
  run=$(tr -d '\n' <<<"$answer" | grep -o '"check_runs": *\[.*' | head -c 4000)
  if ! grep -q '"name": *"ci-passed"' <<<"$run"; then echo pending; return; fi
  if ! grep -q '"status": *"completed"' <<<"$run"; then echo pending; return; fi
  conclusion=$(grep -o '"conclusion": *"[a-z_]*"' <<<"$run" | head -1 | cut -d'"' -f4)
  if [[ $conclusion == success ]]; then echo success; else echo failure; fi
}

fail() {
  echo "✗ $1"
  echo "$target" > "$STATE/failed"
  exit 1
}

if [[ ${1:-} != --force && ${ORYNE_SKIP_CI_GATE:-} != 1 ]]; then
  case $(ci_state "$target") in
    success) ;;
    failure)
      echo "✗ CI failed for $(git log -1 --format='%h %s' "$target"): not deploying"
      echo "$target" > "$STATE/failed"
      exit 1 ;;
    pending) echo "… waiting for CI on $(git log -1 --format='%h' "$target")"; exit 0 ;;
    *) echo "… couldn't read CI status from GitHub; not deploying blind"; exit 0 ;;
  esac
fi

echo "▸ Deploying $(git log -1 --format='%h %s' "$target")"
# The server never has its own commits or edits to the checkout,
# so master is always a fast-forward. Settings live in gitignored files.
git merge --ff-only --quiet "$target" || fail "master can't be fast-forwarded: is the checkout edited?"

echo "▸ Building"
# Baked into the images, so /v1/info says which commit is running.
export ORYNE_COMMIT=$target
"${COMPOSE[@]}" build --pull || fail "build failed; the running containers were not touched"

echo "▸ Starting"
"${COMPOSE[@]}" up -d --remove-orphans || fail "docker compose up failed"

echo "▸ Waiting for health checks"
for _ in $(seq 1 60); do
  states=$("${COMPOSE[@]}" ps --format '{{.Service}} {{.Health}}')
  if ! grep -qE ' (starting|unhealthy)$' <<<"$states"; then
    echo "$states" | sed 's/^/  /'
    echo "$target" > "$STATE/deployed"
    rm -f "$STATE/failed"
    docker image prune -f > /dev/null
    echo "✓ Deployed $(git log -1 --format='%h')"
    exit 0
  fi
  if grep -q ' unhealthy$' <<<"$states"; then break; fi
  sleep 5
done

echo "$states" | sed 's/^/  /'
for service in $(awk '$2 != "healthy" && $2 != "" {print $1}' <<<"$states"); do
  echo "── last log lines of $service"
  "${COMPOSE[@]}" logs --tail 40 "$service"
done
fail "not every service came up healthy"
