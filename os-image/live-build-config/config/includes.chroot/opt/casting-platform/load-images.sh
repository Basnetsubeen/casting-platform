#!/bin/sh
set -eu
cd /opt/casting-platform
# Docker state is shared by both slots. A previous release can have containers
# restarting before Compose runs, especially after an interrupted trial.
retired=no
for service in backend casting-proxy cms db tv-landing; do
  tarball="images/$service.tar"
  read -r tag expected < "$tarball.id"
  test -s "$tarball" && test -n "$tag" && test -n "$expected" || exit 1
  if [ "$(docker image inspect --format '{{.Id}}' "$tag" 2>/dev/null || true)" = "$expected" ]; then
    echo "already loaded: $tag"
    continue
  fi
  if [ "$retired" = no ]; then
    previous=$(docker ps -aq --filter label=com.docker.compose.project=casting-platform)
    if [ -n "$previous" ]; then
      echo "Stopping previous release before importing images"
      docker-compose down --timeout 20
    fi
    retired=yes
  fi
  # Restore an existing immutable image without importing its archive again.
  if [ "$(docker image inspect --format '{{.Id}}' "$expected" 2>/dev/null || true)" = "$expected" ]; then
    echo "restoring cached image: $tag"
    docker tag "$expected" "$tag"
  else
    echo "loading: $tarball"
    docker load -i "$tarball"
  fi
  test "$(docker image inspect --format '{{.Id}}' "$tag")" = "$expected"
done
