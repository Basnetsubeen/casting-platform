#!/bin/sh
# Only for newly created, isolated test containers. Requires prebuilt service images; builds the backend.
set -eu
test "${1:-}" = --disposable
cd "$(dirname "$0")/../.."
project="catalog-test-$(date +%s)-$$"
dc() {
  docker compose -p "$project" -f docker-compose.yml -f docker-compose.services.yml "$@"
}
trap 'dc down --volumes --rmi local' EXIT
dc up --pull never --no-build --no-deps -d service-radius service-snmp service-pms
probe() {
  dc exec -T "service-$1" node -e '
    const path=process.argv[1];
    const req=require("http").request({socketPath:"/control/service.sock",method:path==="/"?"GET":"POST",path},res=>{
      let text="";res.on("data",b=>text+=b);
      res.on("end",()=>{
        const snapshot=JSON.parse(text);
        console.log(snapshot.service,snapshot.state,snapshot.detail);
        if(res.statusCode!==200 || snapshot.state!==process.argv[2])process.exit(1);
      });
    });
    req.setTimeout(3000,()=>req.destroy());
    req.end();
  ' "$2" "$3"
}
ready() {
  for i in $(seq 1 20);do
    if probe "$1" / "$2" 2>/dev/null;then return 0;fi
    sleep 1
  done
  return 1
}
for service in radius snmp pms;do ready "$service" healthy;done
# The console reads these sockets through the backend, which runs with most root powers removed.
dc build -q backend
dc run --rm --no-deps -T backend node -e '
  for(const id of ["radius","snmp","pms"])require("net").connect("/run/catalog/"+id+"/service.sock")
    .on("connect",function(){console.log("backend reaches",id);this.destroy()})
    .on("error",e=>{console.log("backend cannot reach",id,e.code);process.exitCode=1});
'
probe radius /stop stopped
dc restart service-radius
ready radius stopped
probe radius /start starting
ready radius healthy
probe pms /restart starting
ready pms healthy
dc exec -T service-snmp node -e '
  const fs=require("fs"),pid=Number(fs.readFileSync("/tmp/snmp.pid","utf8"));
  if(pid<=1||fs.readFileSync("/proc/"+pid+"/comm","utf8").trim()!=="snmpd")process.exit(1);
  process.kill(pid,"SIGKILL");
'
sleep 2
ready snmp healthy
echo 'PASS service checks, persisted stop, restart and crash recovery'
