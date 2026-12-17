#!/bin/sh
# Run from backend/. Each suite migrates its own disposable database.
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
for name in fleet_scope_test fleet_recovery_test fleet_brand_test;do
 docker exec "$db" createdb -U postgres "$name"
 DATABASE_URL="$base/$name" ./node_modules/.bin/prisma migrate deploy
done
export FLEET_SCOPE_TEST_URL="$base/fleet_scope_test" FLEET_RECOVERY_TEST_URL="$base/fleet_recovery_test" FLEET_BRAND_TEST_URL="$base/fleet_brand_test"
npm test -- --no-file-parallelism
