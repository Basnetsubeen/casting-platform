#!/bin/sh
set -e
for tarball in /opt/casting-platform/images/*.tar; do
  tag=$(tar -xOf "$tarball" manifest.json | grep -o '"RepoTags":\["[^"]*"' | sed -E 's/.*\["([^"]*)"/\1/')
  if [ -n "$tag" ] && docker image inspect "$tag" > /dev/null 2>&1; then
    echo "already loaded: $tag"
  else
    echo "loading: $tarball"
    docker load -i "$tarball"
  fi
done
