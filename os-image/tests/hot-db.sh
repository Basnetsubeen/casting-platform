#!/usr/bin/env bash
# Two disposable PostgreSQL nodes, a migrating service alias and a continuously
# connected Prisma client. No published ports, host directory mounts or pulls.
set -euo pipefail
[[ $# == 1 && $1 == --disposable ]] || exit 2
cd "$(dirname "$0")/../.."
scratch=$(mktemp -d)
tag="hotel-qa-$(basename "$scratch" | tr '[:upper:]' '[:lower:]' | tr -d .)"
cleanup() {
  if [[ -n ${watch:-} ]]; then kill "$watch" 2>/dev/null || true; wait "$watch" || true; fi
  for c in "${client:-}" "${a:-}" "${b:-}"; do
    if [[ -n $c ]]; then docker rm -fv "$c" >/dev/null; fi
  done
  for n in "${front:-}" "${back:-}"; do
    if [[ -n $n ]]; then docker network rm "$n" >/dev/null; fi
  done
}
trap cleanup EXIT
front=$(docker network create --internal "$tag-app")
back=$(docker network create --internal "$tag-sync")
export POSTGRES_PASSWORD=$(python3 -c 'import secrets;print(secrets.token_hex(24))')
export REPL_PASS=$(python3 -c 'import secrets;print(secrets.token_hex(24))')
common=(--pull never --label hotelpair=managed --network "$tag-sync" --tmpfs /var/lib/postgresql/data:rw,size=512m)
a=$(docker run -d "${common[@]}" --network-alias primary -e POSTGRES_PASSWORD postgres:16)
docker network connect --alias db "$front" "$a"
sql() { docker exec -u postgres "$1" psql -XqAt -v ON_ERROR_STOP=1 -d postgres -c "$2"; }
for _ in {1..40}; do docker exec "$a" pg_isready -h 127.0.0.1 -U postgres >/dev/null && break; sleep 1; done
docker exec -i -u postgres "$a" psql -Xq -v ON_ERROR_STOP=1 <<SQL
CREATE ROLE mirror LOGIN REPLICATION PASSWORD '$REPL_PASS';
SQL
docker exec -u postgres "$a" sh -ec 'echo "host replication mirror all scram-sha-256" >> "$PGDATA/pg_hba.conf"'
sql "$a" 'SELECT pg_reload_conf()'
export DATABASE_URL="postgresql://postgres:$POSTGRES_PASSWORD@db:5432/postgres?connect_timeout=2&pool_timeout=3"
client=$(docker run -d --pull never --network "$tag-app" -e DATABASE_URL "${HOT_TEST_BACKEND:-casting-health-backend:candidate}" sleep 600)
docker exec "$client" ./node_modules/.bin/prisma migrate deploy >"$scratch/migrate"
b=$(docker run -d "${common[@]}" -e REPL_PASS --entrypoint bash postgres:16 -ec '
  chown postgres "$PGDATA"
  chmod 700 "$PGDATA"
  export PGPASSWORD=$REPL_PASS
  gosu postgres pg_basebackup -D "$PGDATA" -R -X stream -d "host=primary user=mirror application_name=hotel_secondary"
  exec gosu postgres postgres -D "$PGDATA"')
for _ in {1..50}; do
  if [[ $(sql "$a" "select count(*) from pg_stat_replication where state='streaming'") == 1 ]]; then break; fi
  sleep 1
done
[[ $(sql "$b" "SELECT pg_is_in_recovery()") == t ]]
sql "$a" "ALTER SYSTEM SET synchronous_standby_names = 'hotel_secondary'"
sql "$a" "ALTER SYSTEM SET synchronous_commit = 'remote_apply'"
sql "$a" 'SELECT pg_reload_conf()'
python3 os-image/ha/hot_db.py "$a" "$b" "$front" "$scratch/state" >"$scratch/watch" &
watch=$!
for _ in {1..40}; do
  kill -0 "$watch"
  if grep -q SYNCHRONIZED "$scratch/watch"; then break; fi
  sleep 1
done
grep SYNCHRONIZED "$scratch/watch"
docker exec -i "$client" node - >"$scratch/client" <<'NODE' &
const db = new (require('@prisma/client').PrismaClient)();
(async()=>{
 const until = Date.now()+30000;
 const valid = new Date(Date.now()+3600000);
 await db.$transaction([
   db.room.create({data:{id:"room",roomNumber:"105",chromecastIp:"192.0.2.7",pairingCode:"8610",pairingCodeUntil:valid}}),
   db.castSession.create({data:{id:"cast",roomId:"room",guestDeviceId:"qa",guestSessionId:"stay",expiresAt:valid}}),
   db.wifiSession.create({data:{id:"wifi",mac:"02:00:00:00:12:01",ip:"192.0.2.4",method:"TERMS",planId:"qa",downKbps:1000,upKbps:1000,startedAt:new Date(),expiresAt:valid}}),
   db.iptvChannel.createMany({data:["TV","RADIO"].map((kind,i)=>({id:kind,number:i+1,name:kind,kind,source:"udp://239.1.1.1:5000",isActive:true}))}),
   db.siteConfig.create({data:{id:"qa",payload:{saved:true}}})
 ]);
 let last=Date.now(), misses=0;
 console.log("COMMITTED");
 while(Date.now()<until){
   try {
     const [row]=await db.$queryRawUnsafe("select current_setting('synchronous_standby_names') as sync");
     if(row.sync===""){
       const rows=await Promise.all([db.room.count(),db.castSession.count({where:{status:"ACTIVE"}}),db.wifiSession.count({where:{endedAt:null}}),db.iptvChannel.count({where:{isActive:true}}),db.siteConfig.count({where:{id:"qa"}})]);
       if(rows.join()!=="1,1,1,2,1") throw Error("Missing guest data");
       await db.siteConfig.update({where:{id:"qa"},data:{payload:{recovered:true}}});
       console.log("PASS Prisma read and write recovery, last good query to new write", Date.now()-last, "ms, failed polls", misses);
       return;
     }
     last=Date.now();
   } catch(e){ if(e.message==="Missing guest data") throw e; misses++; }
   await new Promise(resolve=>setTimeout(resolve,100));
 }
 throw Error("Application did not reconnect");
})().catch(e=>{ console.log("FAIL",e.code || e.name);process.exitCode=1; }).finally(()=>db.$disconnect());
NODE
reader=$!
for _ in {1..60}; do grep -q COMMITTED "$scratch/client" && break; kill -0 "$reader"; sleep .2; done
grep COMMITTED "$scratch/client"
[[ $(sql "$b" 'SELECT count(*) FROM "CastSession"') == 1 ]]
docker kill "$a" >/dev/null
wait "$reader" || { cat "$scratch/client"; exit 1; }
wait "$watch"
watch=
cat "$scratch/watch" "$scratch/client"
grep -q promoted "$scratch/state"
[[ $(sql "$b" "SELECT pg_is_in_recovery()") == f ]]
