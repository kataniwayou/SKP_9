#!/usr/bin/env bash
# Fire analyst-monitor exactly once: one-shot cron two minutes ahead on its entry step, start, wait for
# the step to begin, stop, restore the original workflow row. A workflow has no cron of its own: the
# schedule is the entry step's cron (entryCrons, by step id). Usage: fire-once.sh <label>
set -euo pipefail
API=http://localhost:18080/api/v1
WF=208cba76-d635-4721-9aff-a7f22ee09224
DIR=${FIRE_DIR:-${TEMP:-/tmp}/analyst-fire}; mkdir -p "$DIR"
LABEL=${1:-fire}

curl -sf "$API/workflows/$WF" > "$DIR/wf-original-$LABEL.json"
# the (single) entry step, and the cron it fires on
ENTRY=$(python -c "import json,sys;print(json.load(open(sys.argv[1]))['entryStepIds'][0])" "$DIR/wf-original-$LABEL.json")
ORIG_CRON=$(python -c "import json,sys;print((json.load(open(sys.argv[1])).get('entryCrons') or {}).get(sys.argv[2],''))" "$DIR/wf-original-$LABEL.json" "$ENTRY")
[ "$ORIG_CRON" = "0 9,39 * * * *" ] || { echo "unexpected original entry cron: $ORIG_CRON"; exit 1; }

# minute two ahead (UTC), avoiding the original 9/39 minutes
M=$(date -u -d '+2 min' +%-M); H=$(date -u -d '+2 min' +%-H)
CRON="0 $M $H * * *"
python - "$DIR/wf-original-$LABEL.json" "$CRON" "$ENTRY" > "$DIR/wf-oneshot-$LABEL.json" <<'EOF'
import json,sys
w=json.load(open(sys.argv[1]))
body={k:w[k] for k in ('name','version','description','entryStepIds','assignmentIds','cacheIds')}
body['entryCrons']={**(w.get('entryCrons') or {}), sys.argv[3]: sys.argv[2]}
print(json.dumps(body))
EOF
NF=$(python -c "import json,sys;print(len(json.load(open(sys.argv[1]))['entryCrons'][sys.argv[2]].split()))" "$DIR/wf-oneshot-$LABEL.json" "$ENTRY")
[ "$NF" = 6 ] || { echo "cron field count $NF"; exit 1; }
echo "one-shot entry cron: $CRON"
trap 'echo "ERROR: stopping $WF"; curl -s -X POST "$API/orchestration/stop" -H "Content-Type: application/json" --data "\"$WF\"" -o /dev/null -w "stop %{http_code}\n"' ERR
curl -sf -X PUT "$API/workflows/$WF" -H 'Content-Type: application/json' --data @"$DIR/wf-oneshot-$LABEL.json" -o /dev/null -w "PUT one-shot %{http_code}\n"
# BaseApi refuses (422 workflowRunning) a start while the workflow is live, and a stop is queued: stop, wait until it leaves /live
curl -s -X POST "$API/orchestration/stop" -H 'Content-Type: application/json' --data "\"$WF\"" -o /dev/null -w "stop before start %{http_code}\n"
for i in $(seq 1 30); do
  LIVE=$(curl -sf "$API/orchestration/live")
  case "$LIVE" in *"$WF"*) ;; *) break ;; esac
  [ "$i" = 30 ] && { echo "$WF still live 60 s after stop"; exit 1; }
  sleep 2
done
SINCE=$(date -u +%Y-%m-%dT%H:%M:%SZ)
curl -s -X POST "$API/orchestration/start" -H 'Content-Type: application/json' --data "\"$WF\"" -o /dev/null -w "start %{http_code}\n"

# wait (max 6 min) for an analyst pod to log that it is running the step
for i in $(seq 1 72); do
  if kubectl -n skp logs -l app=processor-analyst --tail=-1 --since-time="$SINCE" 2>/dev/null | grep -qi "running the step"; then
    echo "step started at $(date -u +%H:%M:%SZ)"; break
  fi
  sleep 5
done

curl -s -X POST "$API/orchestration/stop" -H 'Content-Type: application/json' --data "\"$WF\"" -o /dev/null -w "stop %{http_code}\n"
python - "$DIR/wf-original-$LABEL.json" > "$DIR/wf-restore-$LABEL.json" <<'EOF'
import json,sys
w=json.load(open(sys.argv[1]))
body={k:w[k] for k in ('name','version','description','entryStepIds','assignmentIds','cacheIds')}
body['entryCrons']=w.get('entryCrons') or {}
print(json.dumps(body))
EOF
curl -sf -X PUT "$API/workflows/$WF" -H 'Content-Type: application/json' --data @"$DIR/wf-restore-$LABEL.json" -o /dev/null -w "PUT restore %{http_code}\n"
curl -sf "$API/workflows/$WF" | python -c "import json,sys;print('entry cron now:',(json.load(sys.stdin).get('entryCrons') or {}).get(sys.argv[1]))" "$ENTRY"
echo "since=$SINCE"
