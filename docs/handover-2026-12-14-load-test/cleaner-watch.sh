#!/bin/bash
# waits until every feed has wiped at least once (max 60 min), then reports cleaner effect
S="$1"; end=$(( $(date +%s) + 3600 ))
while [ $(date +%s) -lt $end ]; do
  n=0; for f in "$S"/feed-x10.log "$S"/feed-f*.log; do [ "$(grep -c 'wiped' $f)" -ge 2 -o \( "$f" != "$S/feed-x10.log" -a "$(grep -c 'wiped' $f)" -ge 1 \) ] && n=$((n+1)); done
  [ $n -ge 10 ] && break; sleep 30
done
echo "== $(date +%T) feeds wiped: $n/10"
for f in "$S"/feed-x10.log "$S"/feed-f*.log; do echo "$(basename $f): $(grep -E 'settling|wiped|WARNING' $f | tail -2 | tr '\n' ' ')"; done
sleep 20
MSYS_NO_PATHCONV=1 docker exec desktop-control-plane sh -c 'for d in /mnt/skp-files/in /mnt/skp-files/in/f* /mnt/skp-files/out; do printf "%s=%s " $d $(ls -1 $d | grep -c sim-); done; echo; du -sm /mnt/skp-files'
echo "== FileFetcher 'does not exist' since 13:38:"; kubectl -n skp logs deploy/processor-filefetcher --since-time=2026-12-14T11:38:00Z 2>/dev/null | grep -c 'does not exist'
kubectl -n skp logs deploy/processor-filefetcher --since-time=2026-12-14T11:38:00Z 2>/dev/null | grep 'does not exist' | grep -oE 'sim-[0-9]+-[a-z]+' | sed -E 's/sim-[0-9]+-//' | sort | uniq -c
echo "== restarts"; kubectl -n skp get pods --no-headers | awk '{print $1,$4}' | grep -E 'processor|orchestrator'
