#!/bin/bash
# One load step: ./run.sh <scen> <vus> <dur> <out-dir>   (needs: gc-k-pg container, next start on :3217, sessions.json in <out-dir>)
# Prints the k6 RESULT line, then DB-side numbers: statements that took the most total time, peak connections, lock waits.
set -u
SCEN=$1 VUS=$2 DUR=$3 OUT=$4
PG="docker exec gc-k-pg psql -U postgres -d gc_scale -At"
HERE="$(cd "$(dirname "$0")" && pwd)"
$PG -c "select pg_stat_statements_reset()" >/dev/null
$PG -c "select pg_stat_reset()" >/dev/null 2>&1
SECS=${DUR%s}
SPID=${SERVER_PID:-$(netstat -ano | grep ":3217 .*LISTENING" | head -1 | awk '{print $NF}')}
cpu() { powershell -NoProfile -c "(Get-Process -Id $SPID).CPU" | tr -d ''; }
CPU0=$(cpu)
( for i in $(seq 1 $((SECS + 5))); do $PG -c "select count(*) filter (where state='active'), count(*) filter (where backend_type='client backend' and datname='gc_scale'), count(*) filter (where wait_event_type='Lock') from pg_stat_activity"; sleep 1; done ) > "$OUT/pgsample.txt" &
SAMP=$!
MSYS_NO_PATHCONV=1 docker run --rm --cpus=1 -v "$OUT:/data" -v "$HERE:/scripts" -e SCEN=$SCEN -e VUS=$VUS -e DUR=$DUR -e BASE=http://host.docker.internal:3217 ${K6_ENV:-} grafana/k6 run --quiet /scripts/k6.js 2>&1 | grep -E "RESULT|ERRO|WARN|level=error" | head -20 > "$OUT/last-$SCEN-$VUS.txt"; node "$HERE/fmt.mjs" "$OUT/last-$SCEN-$VUS.txt"
wait $SAMP
CPU1=$(cpu)
awk -v a=$CPU0 -v b=$CPU1 -v s=$SECS 'BEGIN{printf "NODE CPU: %.1f cpu-seconds in %d s = %.0f pct of one core\n", b-a, s, (b-a)/s*100}'
echo "PGSAMPLE (active, total client conns, lock waiters) max: $(awk -F'|' '{a=($1>a)?$1:a; c=($2>c)?$2:c; l=($3>l)?$3:l} END {print a, c, l}' "$OUT/pgsample.txt")"
$PG -F' | ' -c "select round(total_exec_time::numeric/1000,1) as total_s, calls, round(mean_exec_time::numeric,2) as mean_ms, rows, left(regexp_replace(query, '\s+', ' ', 'g'), 110) from pg_stat_statements where query not like '%pg_stat%' order by total_exec_time desc limit 6"
