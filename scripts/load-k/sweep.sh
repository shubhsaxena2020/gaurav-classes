#!/bin/bash
# Steps one scenario up through the given VU counts: ./sweep.sh <scen> "<vus list>" <dur> <out-dir>
SCEN=$1; STEPS=$2; DUR=$3; OUT=$4
for v in $STEPS; do
  echo "=== $SCEN $v $(date +%H:%M:%S)"
  "$(dirname "$0")/run.sh" $SCEN $v $DUR "$OUT"
  sleep 5
done
