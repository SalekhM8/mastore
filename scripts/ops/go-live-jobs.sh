#!/usr/bin/env bash
# One-off: switch production background jobs from Inngest to Supabase pg_cron (3 Nov 2026).
# Generates the shared secret, puts it on Vercel and in Supabase Vault, applies the migration, and
# deploys this branch. The secret is never printed. Run from the repo root on ops/jobs-on-supabase.
set -euo pipefail
cd "$(dirname "$0")/../.."
[ "$(git branch --show-current)" = "ops/jobs-on-supabase" ] || { echo "Switch to ops/jobs-on-supabase first."; exit 1; }
set -a; . ./.env.local; set +a

S=$(openssl rand -hex 32)

echo "1/4 Secret on Vercel"
vercel env rm JOBS_CRON_SECRET production --yes >/dev/null 2>&1 || true
printf '%s' "$S" | vercel env add JOBS_CRON_SECRET production >/dev/null

echo "2/4 Database change (pg_cron, job leases, webhook retry columns)"
node_modules/.bin/supabase db push --db-url "$DATABASE_URL" --yes

echo "3/4 Address and secret in Supabase Vault"
psql "$DATABASE_URL" -X -q -v ON_ERROR_STOP=1 -v s="$S" <<'SQL'
delete from vault.secrets where name in ('jobs_tick_url', 'jobs_tick_secret');
select vault.create_secret('https://mastorehq.com/api/jobs/tick', 'jobs_tick_url');
select vault.create_secret(:'s', 'jobs_tick_secret');
SQL

echo "4/4 Deploy"
vercel --prod --yes | tail -2
echo "Done. Jobs start within a minute of the deploy finishing."
