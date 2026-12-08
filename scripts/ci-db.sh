#!/usr/bin/env bash
# Builds the throwaway database the E2E suite runs on in CI, inside the local Supabase stack (`supabase start`):
# production's schema as of the baseline migration (supabase/ci/schema.sql, structure only, no rows), the reference
# rows the app needs (supabase/ci/reference-data.sql), then every migration numbered after the baseline, so a new
# migration is tried on a production-shaped database before it is applied to production by hand.
#
# Refreshing the baseline after applying migrations to production (keeps this script fast and the file honest):
#   supabase db dump --linked --project-ref <ref> -s public -f supabase/ci/schema.sql   and set BASELINE below.
set -euo pipefail

BASELINE=82
DB_URL="${CI_DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
run() { psql "$DB_URL" -v ON_ERROR_STOP=1 -q -X "$@"; }

cd "$(dirname "$0")/.."

# pg_trgm lives in public on production, so the public-only dump leaves it out.
run -c 'create extension if not exists pg_trgm with schema public'
run -f supabase/ci/schema.sql
run -f supabase/ci/reference-data.sql

for f in supabase/migrations/[0-9]*.sql; do
  n=$(basename "$f" | cut -d_ -f1)
  if (( 10#$n > BASELINE )); then
    echo "migration $(basename "$f")"
    run -1 -f "$f"
  fi
done

# PostgREST caches the schema it saw at start-up.
run -c "notify pgrst, 'reload schema'"
echo "database ready (baseline $(printf '%03d' "$BASELINE"))"
