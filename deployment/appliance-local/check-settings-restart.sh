#!/usr/bin/env bash
# Exercise local, isolated disposable containers only. Requires a schema-only pg_dump -Fc.
set -euo pipefail
: "${EMPTY_SCHEMA:?Specify a trusted, migrated, schema-only PostgreSQL archive}"
: "${GATEWAY_IMAGE:?Specify a locally built network-config-service simulator image}"
test -r "$EMPTY_SCHEMA"
case "${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}" in
  unix://*) ;;
  *) echo "Use a local Docker socket." >&2; exit 1 ;;
esac

db=""
gw=""
cleanup(){
  if [ -n "$gw" ]; then docker rm -fv "$gw" >/dev/null; fi
  if [ -n "$db" ]; then docker rm -fv "$db" >/dev/null; fi
}
trap cleanup EXIT
db=$(docker run --pull=never --network none -d -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16)
gw=$(docker run --pull=never --network none -d --cap-drop ALL --security-opt no-new-privileges:true -v /sandbox "$GATEWAY_IMAGE")
ready(){
  for i in {1..50};do
    if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres >/dev/null && docker exec "$gw" test -S /run/network-config-service/network-config.sock;then sleep 1;return;fi
    sleep 0.3
  done
  exit 1
}
ready
docker exec -i "$db" pg_restore -U postgres --schema-only --no-owner --no-acl --exit-on-error -d postgres < "$EMPTY_SCHEMA"
sql(){ docker exec -i "$db" psql -X -v ON_ERROR_STOP=1 -U postgres -Atq; }
sql <<'SQL'
INSERT INTO "SiteConfig" (id,payload,"updatedAt") VALUES ('firewall-capacity-plan','{"counts":[1600,710,710,4000,90,10],"reserve":20}',now());
INSERT INTO "IptvChannel" (id,number,name,kind,source,"backupSource") VALUES ('test',11,'Test','TV','udp://239.11.1.1:2000','udp://239.11.1.2:2000');
INSERT INTO "WifiPlan" (id,name,"downKbps","upKbps","maxDevices","durationMinutes","updatedAt") VALUES ('test','Guest',15000,5000,4,60,now());
INSERT INTO "FleetPolicy" (id,version,settings,actor,"actorId") VALUES ('test',3,'{"enabled":true}','test','test');
SQL
snapshot(){
  sql <<'SQL'
SELECT row_to_json(t) FROM "SiteConfig" t;
SELECT row_to_json(t) FROM "IptvChannel" t;
SELECT row_to_json(t) FROM "WifiPlan" t;
SELECT row_to_json(t) FROM "FleetPolicy" t;
SQL
}
before=$(snapshot)
test -n "$before"
check(){
docker exec -i "$gw" node --input-type=module - "$1" <<'JS'
import http from "node:http";
import assert from "node:assert/strict";
function call(body, path = "/gateway") {
 return new Promise((resolve,reject)=>{
  const r=http.request({socketPath:process.env.NETWORK_CONFIG_SOCKET_PATH,path,headers:{"content-type":"application/json"},method:body?"POST":"GET"},res=>{
   let raw="";res.on("data",chunk=>raw+=chunk);
   res.on("end",()=>res.statusCode===200? resolve(JSON.parse(raw)):reject(Error(raw)));
  });r.on("error",reject);r.end(JSON.stringify(body))
 });
}
const step=process.argv[2];
let s=await call();
assert(s.simulation);
if(step==="draft") {
  assert.equal((await call({nightly:true}, "/lines")).nightly, true);
} else {
  assert.equal((await call(undefined, "/lines")).nightly, true);
}
const savedRule={from:"port2",to:"port1",protocol:"tcp",port:8443,action:"drop",name:"Saved office block"};
const run=async(action,plan)=>s=await call({actor:"test",action,base:s.base,plan,changeId:s.pending?.id});
if(step==="draft"){
 await run("saveDraft",{...s.config,rules:[savedRule]});
 assert.equal(s.draft.plan.rules[0].port,8443)
} else if(step==="confirm") {
 assert.equal(s.draft.plan.rules[0].port,8443);
 assert(!s.config.rules?.length);
 await run("apply",s.draft.plan);
 assert(s.pending);await run("confirm");
 assert(!s.pending);assert.deepEqual(s.config.rules,[savedRule]);
} else {
 assert(!s.pending);assert(!s.draft);assert.deepEqual(s.config.rules,[savedRule]);
 if(step==="trial") {
   await run("apply",{...s.config,rules:[{...savedRule,port:9443}]});
   assert(s.pending);assert.equal(s.config.rules[0].port,9443);
 }
}
console.log(step, "verified");
JS
}
for step in draft confirm trial;do
 check "$step"
 docker kill -s KILL "$db" "$gw" >/dev/null
 docker start "$db" "$gw" >/dev/null
 ready
 test "$(snapshot)" = "$before"
 echo "Database settings identical after abrupt stop"
done
check recovered
docker stop "$db" "$gw" >/dev/null
docker start "$db" "$gw" >/dev/null
ready
test "$(snapshot)" = "$before"
check clean-restart
