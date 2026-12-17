#!/bin/sh
# Run from this directory. Only the rule definitions and test data are mounted.
set -eu
docker run --rm --network none --entrypoint /bin/promtool \
  -v "$PWD:/rules:ro" -w /rules \
  prom/prometheus@sha256:63805ebb8d2b3920190daf1cb14a60871b16fd38bed42b857a3182bc621f4996 test rules hotel.test.yml
