#!/bin/sh
set -e
for tarball in /opt/casting-platform/images/*.tar; do
  read -r tag expected < "$tarball.id"
  if [ "$(docker image inspect --format '{{.Id}}' "$tag" 2>/dev/null || true)" = "$expected" ]; then
    echo "already loaded: $tag"
  else
    echo "loading: $tarball"
    docker load -i "$tarball"
    test "$(docker image inspect --format '{{.Id}}' "$tag")" = "$expected"
  fi
done
