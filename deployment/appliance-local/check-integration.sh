#!/usr/bin/env bash
# Run from the repository root. All database writes are to a disposable local container.
set -euo pipefail
umask 077
: "${EMPTY_SCHEMA:?Set EMPTY_SCHEMA to a migrated schema-only pg_dump -Fc archive}"
: "${DRILL_TEST_DIR:?Set DRILL_TEST_DIR to a trusted synthetic engineering lab evidence directory}"
: "${HEADEND_TEST_IMAGE:?Set HEADEND_TEST_IMAGE to a local Linux headend test image}"
test -r "$EMPTY_SCHEMA"
test -r "$DRILL_TEST_DIR/input.json"
test -r "$DRILL_TEST_DIR/original.json"
export DRILL_TEST_DIR="$(cd "$DRILL_TEST_DIR" && pwd)"
case "${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}" in
  unix://*) ;;
  *) echo "Use a local Docker socket." >&2; exit 1 ;;
esac

# Only the disposable, disconnected multicast lab needs NET_ADMIN.
(cd headend-service; COPYFILE_DISABLE=1 tar -cf - src test tsconfig.json) |
  docker run -i --rm --pull never --network none --cap-add NET_ADMIN \
    --security-opt no-new-privileges:true --entrypoint sh "$HEADEND_TEST_IMAGE" \
    -ec 'tar -xf -; npm run build; sh test/linux.sh'

export POSTGRES_PASSWORD
POSTGRES_PASSWORD=$(openssl rand -hex 24)
db=$(docker run --rm -d --pull never -e POSTGRES_PASSWORD --tmpfs /var/lib/postgresql/data \
  -p 127.0.0.1::5432 postgres:16)
trap 'docker stop "$db" >/dev/null' EXIT
for i in {1..45}; do
  if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; then break; fi
  sleep 1
done
port=$(docker port "$db" 5432/tcp | cut -d: -f2)
[[ "$port" =~ ^[0-9]+$ ]]
base="postgresql://postgres:$POSTGRES_PASSWORD@127.0.0.1:$port"
unset POSTGRES_PASSWORD
for name in fleet_scope_test wan_delay_test claim_test fleet_brand_test fleet_recovery_test second_admin_test aurora_review_test usage_test; do
  docker exec "$db" createdb -U postgres "$name"
  docker exec -i "$db" pg_restore --schema-only --no-owner --no-acl --exit-on-error -U postgres -d "$name" < "$EMPTY_SCHEMA"
done
export FLEET_SCOPE_TEST_URL="$base/fleet_scope_test" CLAIM_TEST_URL="$base/claim_test"
export FLEET_RECOVERY_TEST_URL="$base/fleet_recovery_test" FLEET_BRAND_TEST_URL="$base/fleet_brand_test"
export FLEET_SECOND_ADMIN_TEST_URL="$base/second_admin_test" DRILL_TEST_URL="$base/aurora_review_test"
export CAST_USAGE_TEST_URL="$base/usage_test" WAN_SESSION_TEST_URL="$base/wan_delay_test"
export DATABASE_URL="$FLEET_SCOPE_TEST_URL"
cd backend
node_modules/.bin/vitest run --maxWorkers=1 --minWorkers=1
