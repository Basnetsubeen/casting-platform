#!/usr/bin/env bash
# Run at the repository root with locally built images, Chrome, playwright-core
# and the compiled backend/dist/mfa.js. Only the two consoles publish ports.
set -euo pipefail
umask 077
case "${DOCKER_HOST:-$(docker context inspect --format '{{.Endpoints.docker.Host}}')}" in
  unix://*) ;;
  *) echo "Use a local Docker socket." >&2; exit 1 ;;
esac
test -r backend/dist/mfa.js
node -e 'require.resolve("playwright-core",{paths:["./cms/tests"]})'
export ACTION_RUN="QA-$(openssl rand -hex 6)"
id="actions-${ACTION_RUN#QA-}"
test -z "$(docker ps -aq --filter label=com.docker.compose.project=$id)"
test -z "$(docker volume ls -q --filter label=com.docker.compose.project=$id)"
T=$(mktemp -d)
export T
stack(){
  docker compose --env-file "$T/sandbox.env" --project-directory "$PWD" -p "$id" \
    -f docker-compose.network-local.yml -f docker-compose.appliance-local.yml \
    -f docker-compose.iptv-local.yml -f deployment/appliance-local/actions.yml "$@"
}
cleanup(){
  stack down -v --timeout 3 >/dev/null || echo "Check disposable project $id" >&2
  rm -rf -- "$T"
}
trap cleanup EXIT
for key in CTRL FLEET PG JWT FJWT MFA PROXY; do
  printf '%s=%s\n' "QA_$key" "$(openssl rand -hex 26)"
done >"$T/sandbox.env"
unset QA_CTRL QA_FLEET QA_PG QA_JWT QA_FJWT QA_MFA QA_PROXY
ready(){
  for port in 37281 37282; do
    for i in {1..60}; do
      if curl --noproxy '*' -fs --max-time 3 "http://127.0.0.1:$port/casting-api/health" >/dev/null; then break; fi
      sleep 1
    done
    curl --noproxy '*' -fsS --max-time 3 "http://127.0.0.1:$port/casting-api/health" >/dev/null
  done
}
stack up -d --pull never --no-build db
wait_for_db(){
  for i in {1..45}; do
    if stack exec -T db pg_isready -U postgres -h 127.0.0.1 >/dev/null 2>&1; then return; fi
    sleep 1
  done
  stack exec -T db pg_isready -U postgres -h 127.0.0.1
}
wait_for_db
for db in controller_test fleet_test; do stack exec -T db createdb -U postgres "$db"; done
stack up -d --pull never --no-build
ready
test "$(stack port cms 3000)" = 127.0.0.1:37281
test "$(stack port fleet 3000)" = 127.0.0.1:37282
export DISPOSABLE_ACTION_TEST=1
node cms/tests/actions.cjs
for test in area-edit landing-conflict; do
  TEST_CONTROLLER_PASSWORD=$(sed -n 's/^QA_CTRL=//p' "$T/sandbox.env") node "cms/tests/$test.cjs"
done
stack kill -s SIGKILL backend fleet-api gateway-simulator db
stack start db
wait_for_db
stack start gateway-simulator backend fleet-api
ready
node cms/tests/actions.cjs --after-restart
