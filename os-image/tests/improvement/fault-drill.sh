#!/bin/bash
# Usage: bash fault-drill.sh /path/to/debian-fixture /new/output-directory
set -euo pipefail
umask 077
[[ $# = 2 && -f "$1/root.ext4" && -f "$1/kernel" && -f "$1/initrd-apple" ]]
fixture=$(cd "$1" && pwd -P)
mkdir "$2"
out=$(cd "$2" && pwd -P)
cd "$(dirname "$0")/../../../backend"
export CHECKPOINT_DISABLE=1 AURORA_CODE_LAB=1 AURORA_BRIEF_MODEL=1
unset DIRECT_URL SHADOW_DATABASE_URL
# Build into private storage. Never replace a running review worker or its dist.
work=$(mktemp -d)
db=''
cleanup() {
  if [[ -n "$db" ]]; then docker --context desktop-linux stop "$db" >/dev/null || true; fi
  rm -rf -- "$work"
}
trap cleanup EXIT
mkdir -p "$work/backend" "$work/os-image/tests"
cp -R src package.json tsconfig.json "$work/backend/"
ln -s "$PWD/node_modules" "$work/backend/node_modules"
cp -R ../os-image/tests/improvement "$work/os-image/tests/"
node node_modules/typescript/bin/tsc -p "$work/backend/tsconfig.json"
password=$(node -p 'require("crypto").randomBytes(24).toString("hex")')
db=$(docker --context desktop-linux run --pull=never -d --rm --tmpfs /var/lib/postgresql/data:rw \
  -p 127.0.0.1::5432 -e POSTGRES_DB=aurora_fault_drill -e POSTGRES_PASSWORD="$password" postgres:16)
for i in {1..50};do
  docker --context desktop-linux exec "$db" pg_isready -h 127.0.0.1 -U postgres -d aurora_fault_drill >/dev/null && break
  sleep .4
done
port=$(docker --context desktop-linux port "$db" 5432/tcp |cut -d: -f2)
[[ "$port" =~ ^[0-9]+$ ]]
export DATABASE_URL="postgresql://postgres:$password@127.0.0.1:$port/aurora_fault_drill"
node node_modules/prisma/build/index.js migrate deploy > "$out/migrations.log"
node "$work/os-image/tests/improvement/drill.mjs" "$fixture" "$out"
# Archive only test approvals and their event history, never the source
# database, service configuration, environment or appliance disk.
docker --context desktop-linux exec "$db" pg_dump -U postgres -d aurora_fault_drill \
  --no-owner --no-privileges --data-only --table='"FleetImprovement"' --table='"AuditEvent"' \
  --table='"FleetHotel"' --table='"JourneyHour"' > "$out/lab-only.sql"
