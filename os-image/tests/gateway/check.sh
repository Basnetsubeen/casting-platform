#!/bin/bash
set -eu
test -f /run/lab/check.mjs
exec node /run/lab/check.mjs
