#!/usr/bin/env bash
# Read-only post-rollout checks for the local Fleet simulator project.
set -euo pipefail
project=casting-fleet-local
db=$project-fleet-db-1
base=http://localhost:3080
export DOCKER_CONTEXT=desktop-linux
[[ $(docker context inspect "$DOCKER_CONTEXT" --format '{{.Endpoints.docker.Host}}') == unix://* ]] || {
  echo "Expected a local Docker Desktop socket" >&2
  exit 1
}
api=$(docker inspect -f '{{.Id}}' "$project-fleet-api-1")
for site in perth sydney; do
  # A running simulator can be stranded in the removed API's namespace.
  if [[ $(docker inspect -f '{{.HostConfig.NetworkMode}}' "$project-$site-1") != "container:$api" ]]; then
    echo "$site still points at another API container. Recreate the local simulator with its original database." >&2
    exit 1
  fi
done
http() { curl --noproxy '*' --connect-timeout 3 --max-time 10 -sS "$@"; }
http -f "$base/fleet" -o /dev/null
http -f "$base/casting-api/health" | grep -Eq '"ok"[[:space:]]*:[[:space:]]*true'
for endpoint in sessions admin-centre devices; do
  [[ $(http -o /dev/null -w '%{http_code}' "$base/casting-api/api/fleet/$endpoint") == 401 ]] || {
    echo "Expected anonymous access to $endpoint to be denied" >&2
    exit 1
  }
done
if docker exec "$api" sh -c 'test "$FLEET_LOCAL_SOCKET_CACHE" = 1'; then
  [[ $(docker inspect -f '{{.HostConfig.NetworkMode}}' "$project-fleet-cache-1") == none ]]
  docker exec -i "$api" node --input-type=module <<'JS'
import { readFileSync } from "node:fs";
import { Redis } from "ioredis";
const cache = new Redis({ path: "/run/fleet-cache/redis.sock", lazyConnect: true,
  password: readFileSync("/run/secrets/fleet-cache", "utf8").trim(),
  connectTimeout: 1000, commandTimeout: 1000, retryStrategy: () => null });
try {
  await cache.connect();
  if (await cache.ping() !== "PONG") throw Error("Redis did not respond");
  console.log("Authenticated Redis socket ready. No cache network.");
} finally { cache.disconnect(); }
JS
fi
# Check every expected source, including one outside the simulator network.
readiness=$(docker exec -i "$db" psql -X -U fleet -d fleet -v ON_ERROR_STOP=1 -Atq <<'SQL'
BEGIN READ ONLY;
SELECT count(*) FROM "_prisma_migrations"
WHERE migration_name IN ('20270108100000_fleet_sessions','20270109100000_fleet_admin_centre') AND finished_at IS NOT NULL AND rolled_back_at IS NULL;
SELECT count(*) FROM "FleetHotel"
WHERE id IN ('test-sydney','test-perth','localhost-controller')
  AND received BETWEEN (now() AT TIME ZONE 'UTC') - interval '2 minutes' AND (now() AT TIME ZONE 'UTC');
COMMIT;
SQL
)
if [[ "$readiness" != $'2\n3' ]]; then
  echo "Expected both Fleet migrations and three recent heartbeats. Check local reporters and retry after two minutes." >&2
  exit 1
fi
echo 'Fleet ready. Console, API, protected APIs, migrations and all three local heartbeats passed.'
