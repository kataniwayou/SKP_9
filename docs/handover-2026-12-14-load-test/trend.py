import json, urllib.request, urllib.parse, time, sys
P="http://localhost:19090/api/v1/query_range"
end=time.time(); start=end-float(sys.argv[1])*3600 if len(sys.argv)>1 else end-29*3600
def q(expr, step=600):
    u=P+"?"+urllib.parse.urlencode(dict(query=expr,start=start,end=end,step=step))
    return json.load(urllib.request.urlopen(u))["data"]["result"]
def slope(vals):
    xs=[float(t) for t,_ in vals]; ys=[float(v) for _,v in vals]
    n=len(xs); 
    if n<3: return 0,0,0
    mx=sum(xs)/n; my=sum(ys)/n
    b=sum((x-mx)*(y-my) for x,y in zip(xs,ys))/max(1e-9,sum((x-mx)**2 for x in xs))
    return b*3600/1e6, ys[0]/1e6, ys[-1]/1e6
by=lambda r: r["metric"].get("exported_instance","?")
rows={}
# min over 1h windows to remove GC sawtooth
for name,expr in [("heapMB",'min_over_time(sum by (exported_instance)(process_runtime_dotnet_gc_heap_size_bytes{source="worker"})[1h:1m])'),
                  ("anonMB",'min_over_time(pipeline_container_memory_anon_bytes{source="worker"}[1h])'),
                  ("contMB",'min_over_time(pipeline_container_memory_bytes{source="worker"}[1h])'),
                  ("wsMB",'min_over_time(pipeline_process_working_set_bytes{source="worker"}[1h])'),
                  ("thr",'max_over_time(pipeline_process_threads{source="worker"}[1h])')]:
    for r in q(expr):
        rows.setdefault(by(r),{})[name]=slope(r["values"]) if name!="thr" else (float(r["values"][0][1]),float(r["values"][-1][1]))
lim={by(r):float(r["value"][1])/2**20 for r in json.load(urllib.request.urlopen("http://localhost:19090/api/v1/query?"+urllib.parse.urlencode(dict(query='pipeline_container_memory_limit_bytes'))))["data"]["result"]}
cons={by(r):float(r["value"][1]) for r in json.load(urllib.request.urlopen("http://localhost:19090/api/v1/query?"+urllib.parse.urlencode(dict(query=f'sum by (exported_instance)(increase(pipeline_messages_consumed_total[{int((end-start)/3600)}h]))'))))["data"]["result"]}
print(f"{'pod':45} {'limMi':>6} {'msgs':>8} | heap first->last slope/h | anon first->last slope/h | cont first->last slope/h | threads")
for k in sorted(rows):
    r=rows[k]; f=lambda n: "%6.1f->%6.1f %+5.2f"%(r[n][1],r[n][2],r[n][0]) if n in r else " "*20
    print(f"{k[:45]:45} {lim.get(k,0):6.0f} {cons.get(k,0):8.0f} | {f('heapMB')} | {f('anonMB')} | {f('contMB')} | {r.get('thr','')}")
