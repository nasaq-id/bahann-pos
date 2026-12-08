#!/usr/bin/env bash
# Runs the workshop E2E suite against the throwaway database of the local Supabase stack: `supabase start`, then
# scripts/ci-db.sh, then this. It starts `next dev` on :3123 pointed at that stack, creates the test tenant with
# scripts/workshop-test-tenant.mjs and runs playwright.workshop.config.ts. Every password is made up for the run.
# This is what the E2E job in .github/workflows/ci.yml runs; nothing here can reach production.
set -euo pipefail
cd "$(dirname "$0")/.."

# Next.js would fill every variable not set here from .env.local, which points at production.
if [[ -e .env.local || -e .env ]]; then
  echo "Refusing to run next to .env.local / .env (production settings); use a clean checkout." >&2
  exit 2
fi

status=$(supabase status -o env 2>/dev/null)
get() { sed -n "s/^$1=\"\{0,1\}\([^\"]*\)\"\{0,1\}$/\1/p" <<<"$status"; }

export TZ=Asia/Jakarta
export NEXT_PUBLIC_SUPABASE_URL=$(get API_URL)
export NEXT_PUBLIC_SUPABASE_ANON_KEY=$(get ANON_KEY)
export SUPABASE_SERVICE_ROLE_KEY=$(get SERVICE_ROLE_KEY)
export JWT_SECRET=$(openssl rand -hex 32)
export CRON_SECRET=$(openssl rand -hex 16)
export NEXT_PUBLIC_APP_URL=http://localhost:3123
export NEXT_TELEMETRY_DISABLED=1
export SUPABASE_PROJECT_REF=local
export E2E_EMAIL=${E2E_EMAIL:-ci@lakupos.test}
export E2E_BASE_URL=$NEXT_PUBLIC_APP_URL
export WORKSHOP_TEST_PASSWORD=$(openssl rand -hex 8)
export WORKSHOP_CASHIER_PASSWORD=$(openssl rand -hex 8)
export WORKSHOP_MANAGER_PASSWORD=$(openssl rand -hex 8)
[[ -n $NEXT_PUBLIC_SUPABASE_URL && -n $SUPABASE_SERVICE_ROLE_KEY ]] || { echo "supabase start first" >&2; exit 2; }

log=${NEXT_LOG:-${RUNNER_TEMP:-/tmp}/next-dev.log}
echo "next dev log: $log"
node_modules/.bin/next dev -p 3123 > "$log" 2>&1 &
next_pid=$!
trap 'kill $next_pid 2>/dev/null || true' EXIT
for _ in $(seq 1 90); do
  curl -fs -o /dev/null http://localhost:3123/login && break
  sleep 2
done

node scripts/workshop-test-tenant.mjs
pnpm exec playwright test -c playwright.workshop.config.ts "$@"
