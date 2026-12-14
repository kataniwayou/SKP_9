"""Round 2: monitor.py plus Redis used memory (L2 holds in-flight branch outputs) and an optional interval arg."""
import json, urllib.request, urllib.parse, time, subprocess, sys, datetime, re
OUT=sys.argv[1]; P="http://localhost:19090/api/v1/query?"
def q(e):
    try: return json.load(urllib.request.urlopen(P+urllib.parse.urlencode(dict(query=e)),timeout=10))["data"]["result"]
    except Exception as ex: return []
def byjob(e): return {r["metric"].get("exported_job","?"):float(r["value"][1]) for r in q(e)}
def lag():
    try:
        o=subprocess.run(["docker","exec","skp-kafka","/opt/kafka/bin/kafka-consumer-groups.sh","--bootstrap-server","localhost:9092","--describe","--group","skp-splitchain"],capture_output=True,text=True,timeout=30).stdout
        return sum(int(l.split()[5]) for l in o.splitlines() if l.startswith("skp-splitchain") and l.split()[5].isdigit())
    except Exception: return -1
def redis_mb():
    try:
        o=subprocess.run(["kubectl","-n","skp","exec","redis-0","--","redis-cli","info","memory"],capture_output=True,text=True,timeout=20).stdout
        return round(int(re.search(r"used_memory:(\d+)",o).group(1))/2**20,1)
    except Exception: return -1
def restarts():
    o=subprocess.run(["kubectl","-n","skp","get","pods","--no-headers"],capture_output=True,text=True).stdout
    return {l.split()[0]:int(l.split()[3]) for l in o.splitlines() if l.startswith(("processor-","orchestrator"))}
r0=restarts()
with open(OUT,"a") as f:
    while True:
        row=dict(t=datetime.datetime.now().strftime("%H:%M:%S"), lag=lag(),
          consumed=byjob('sum by (exported_job)(rate(pipeline_messages_consumed_total{source="worker"}[2m]))*60'),
          anonMB={k:round(v/1e6,1) for k,v in byjob('max by (exported_job)(pipeline_container_memory_anon_bytes{source="worker"})').items()},
          contPct={k:round(v*100,1) for k,v in byjob('max by (exported_job)(pipeline_container_memory_bytes{source="worker"}/pipeline_container_memory_limit_bytes{source="worker"})').items()},
          heapMB={k:round(v/1e6,1) for k,v in byjob('max by (exported_job)(sum by (exported_job,exported_instance)(process_runtime_dotnet_gc_heap_size_bytes{source="worker"}))').items()},
          qdepth=sum(byjob('sum by (exported_job)(max by (queue,exported_job)(pipeline_queue_depth{exported_job="orchestrator"}))').values()),
          dlq=sum(byjob('max by (queue)(pipeline_deadletter_depth)').values()) if q('pipeline_deadletter_depth') else 0,
          threads=byjob('max by (exported_job)(pipeline_process_threads{source="worker"})'),
          redisMB=redis_mb(), restarts={k:v-r0.get(k,0) for k,v in restarts().items() if v-r0.get(k,0)})
        f.write(json.dumps(row)+"\n"); f.flush(); time.sleep(int(sys.argv[2]) if len(sys.argv)>2 else 60)
