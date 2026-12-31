#!/bin/sh
# One-time setup. Refuse to overwrite credentials for an existing instance.
set -eu
umask 077
dir="${LOCAL_FLEET_DIR:?Set LOCAL_FLEET_DIR}/private/fleet-cache"
mkdir -p "$LOCAL_FLEET_DIR/private"
mkdir -m 700 "$dir"
openssl rand -hex 32 >"$dir/password"
{
  printf '%s\n' 'port 0' 'unixsocket /data/redis.sock' 'unixsocketperm 777' \
    'save ""' 'appendonly no' 'maxmemory 64mb' 'maxmemory-policy allkeys-lru'
  printf 'requirepass '
  cat "$dir/password"
} >"$dir/redis.conf"
# Readable by the container's unprivileged Redis UID. The enclosing
# directory remains private, and only this file is mounted into Redis.
chmod 444 "$dir/redis.conf"
