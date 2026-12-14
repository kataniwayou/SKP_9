# independent PromQL for one processor, to compare with Acto's Metrics tab
import json, urllib.request, urllib.parse, sys
pid=sys.argv[1]; P=f'processorId="{pid}"'
def v(e):
    r=json.load(urllib.request.urlopen("http://localhost:19090/api/v1/query?"+urllib.parse.urlencode(dict(query=e))))["data"]["result"]
    return [ (x["metric"].get("service_instance_id",""), float(x["value"][1])) for x in r ]
def one(e):
    r=v(e); return r[0][1] if r else None
q={
 "waiting": f'max(pipeline_queue_depth{{queue="processor-{pid}"}})',
 "consumers": f'max(pipeline_queue_consumers{{queue="processor-{pid}"}})',
 "handled/s": f'sum(rate(pipeline_messages_consumed_total{{{P}}}[1m]))',
 "out/s": f'sum(rate(pipeline_messages_produced_total{{{P},outcome="accepted"}}[1m]))',
 "consumed15": f'sum(increase(pipeline_messages_consumed_total{{{P}}}[15m]))',
 "parked15": f'sum(increase(pipeline_messages_consumed_total{{{P},disposition="parked"}}[15m]))',
 "failedSends15": f'sum(increase(pipeline_messages_produced_total{{{P},outcome!="accepted"}}[15m]))',
 "sends15": f'sum(increase(pipeline_messages_produced_total{{{P}}}[15m]))',
 "workAvg_s": f'sum(rate(pipeline_consumer_duration_seconds_sum{{{P}}}[5m]))/sum(rate(pipeline_consumer_duration_seconds_count{{{P}}}[5m]))',
 "workP95_s": f'histogram_quantile(0.95,sum by (le)(rate(pipeline_consumer_duration_seconds_bucket{{{P}}}[5m])))',
 "queueWaitP95_s": f'histogram_quantile(0.95,sum by (le)(rate(pipeline_queue_wait_seconds_bucket{{{P}}}[5m])))',
 "copies": f'count(pipeline_container_memory_bytes{{{P}}})',
 "deadLetter": f'sum(pipeline_deadletter_depth{{{P}}})',
 "restarts15": f'sum(changes(pipeline_process_start_timestamp_seconds{{{P}}}[15m]))',
 "trend/s": f'deriv(max(pipeline_queue_depth{{queue="processor-{pid}"}})[5m:30s])',
}
R={k:one(e) for k,e in q.items()}
mem=v(f'pipeline_container_memory_bytes{{{P}}}'); lim=dict(v(f'pipeline_container_memory_limit_bytes{{{P}}}'))
best=max(mem,key=lambda m:m[1]/lim.get(m[0],1e18)) if mem else None
if best: R["memMB(best copy)"]=round(best[1]/2**20,1); R["limitMB"]=round(lim[best[0]]/2**20); R["mem%"]=round(100*best[1]/lim[best[0]],1)
if R["workAvg_s"] and R["consumers"]: cap=R["consumers"]/R["workAvg_s"]; R["capacity/s"]=round(cap,1); R["busy%"]=round(100*R["handled/s"]/cap,1)
if R["handled/s"] is not None and R["trend/s"] is not None: arr=R["handled/s"]+R["trend/s"]; R["arriving/s"]=arr; R["keepingUp%"]=round(100*R["handled/s"]/arr,1) if arr>0 else None
if R["consumed15"]: R["parked%"]=round(100*(R["parked15"] or 0)/R["consumed15"],2)
if R["sends15"]: R["failedSends%"]=round(100*(R["failedSends15"] or 0)/R["sends15"],2)
for k,x in R.items(): print(f"{k:18} {x if not isinstance(x,float) else round(x,4)}")
