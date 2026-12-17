#!/bin/bash
# Applies all migrations to a throwaway Postgres and checks the stay-change triggers. Run from backend/.
set -euo pipefail
PORT=${PORT:-54399}
NAME=guest-services-sql-check-$$
docker run -d --rm --name "$NAME" -e POSTGRES_PASSWORD=check -p 127.0.0.1:$PORT:5432 postgres:16 >/dev/null
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT
until docker exec "$NAME" pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done
sleep 2
export DATABASE_URL="postgresql://postgres:check@127.0.0.1:$PORT/postgres"
npx prisma migrate deploy >/dev/null
q() { docker exec -i "$NAME" psql -U postgres -tA -v ON_ERROR_STOP=1 -c "$1"; }
q "INSERT INTO \"Room\"(id,\"roomNumber\",\"chromecastIp\",\"pairingCode\",\"pairingCodeUntil\",\"updatedAt\",\"guestLastName\") VALUES ('r1','101','10.0.0.1','1234',now(),now(),'Old');
INSERT INTO \"RoomTablet\"(\"roomId\") VALUES ('r1');
INSERT INTO \"RoomMessage\"(id,\"roomId\",title,body,\"sentBy\") VALUES ('m1','r1','Hi','Hello','desk');
INSERT INTO \"WakeUpCall\"(\"roomId\",at,\"setBy\") VALUES ('r1',now()+interval '1 hour','ipad');
INSERT INTO \"RoomRequest\"(id,\"roomId\",title) VALUES ('q1','r1','Water');" >/dev/null
stay=$(q "SELECT \"stayId\" FROM \"Room\" WHERE id='r1'")
tstay=$(q "SELECT stay FROM \"RoomTablet\" WHERE \"roomId\"='r1'")
q "UPDATE \"Room\" SET \"guestLastName\"='New' WHERE id='r1'" >/dev/null
[ "$(q "SELECT \"stayId\" FROM \"Room\" WHERE id='r1'")" != "$stay" ] || { echo "stayId unchanged"; exit 1; }
[ "$(q "SELECT stay FROM \"RoomTablet\" WHERE \"roomId\"='r1'")" != "$tstay" ] || { echo "tablet stay unchanged"; exit 1; }
for t in RoomMessage WakeUpCall RoomRequest; do
  [ "$(q "SELECT count(*) FROM \"$t\" WHERE \"roomId\"='r1'")" = 0 ] || { echo "$t not cleared"; exit 1; }
done
echo "GUEST-SERVICES SQL OK"
