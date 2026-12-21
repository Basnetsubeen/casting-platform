#!/bin/sh
# Run from backend/ with sibling casting-proxy dependencies installed.
set -eu
POSTGRES_PASSWORD=$(openssl rand -hex 24)
test -n "$POSTGRES_PASSWORD"
export POSTGRES_PASSWORD
db=$(docker run -d --rm -e POSTGRES_PASSWORD -p 127.0.0.1::5432 --tmpfs /var/lib/postgresql/data postgres:16)
trap 'docker stop -t 5 "$db" >/dev/null' EXIT
for i in $(seq 1 40); do
  docker exec "$db" pg_isready -h 127.0.0.1 -U postgres >/dev/null && break
  sleep 1
done
port=$(docker port "$db" 5432/tcp|cut -d: -f2)
base=postgresql://postgres:$POSTGRES_PASSWORD@127.0.0.1:$port
# Migrate once, including SQL checkout triggers, then clone before any test connects.
docker exec "$db" createdb -U postgres fleet_scope_test
DATABASE_URL="$base/fleet_scope_test" ./node_modules/.bin/prisma migrate deploy
for name in fleet_recovery_test fleet_brand_test wan_delay_test cast_usage_test; do
  docker exec "$db" createdb -U postgres -T fleet_scope_test "$name"
done
export FLEET_SCOPE_TEST_URL="$base/fleet_scope_test" FLEET_RECOVERY_TEST_URL="$base/fleet_recovery_test" FLEET_BRAND_TEST_URL="$base/fleet_brand_test"
export WAN_SESSION_TEST_URL="$base/wan_delay_test" CAST_USAGE_TEST_URL="$base/cast_usage_test"
node --import tsx --test test/cast-http.integration.ts
npm test -- --no-file-parallelism
