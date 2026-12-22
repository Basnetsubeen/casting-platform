#!/bin/sh
# Run in an empty staging directory on the build host.
set -eu
for name in primary backup;do
  set --
  if [ "$name" = primary ];then
    set -- -vf "drawbox=color=black:t=fill:enable='gte(t,35)'" -af "volume=0:enable='gte(t,35)'"
  fi
  ffmpeg -n -v error -f lavfi -i testsrc2=size=160x96:rate=12 -f lavfi -i sine=frequency=440 -t 98 "$@" -c:v libx264 -threads 1 -g 12 -bf 0 -preset ultrafast -b:v 140k -maxrate 190k -bufsize 200k -c:a aac -b:a 64k -muxrate 400000 -pcr_period 10 -f mpegts "$name.ts"
done
