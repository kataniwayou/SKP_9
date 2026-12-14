"""Recompute Acto's Metrics tab and entrance chip from the raw Prometheus answers Acto received,
following docs/superpowers/specs/2026-12-14-acto-metrics-overlay-design.md (4.4, 4.5, 5.3-5.5, 6.2-6.3).
Usage: verify_tab.py caps.json processorId [workflow-steps.json]"""
import json, math, re, sys

EPS = 1e-6
caps = json.load(open(sys.argv[1], encoding="utf-8"))
P = sys.argv[2]
WF = json.load(open(sys.argv[3])) if len(sys.argv) > 3 else {}

# ---------- formatting (spec: rounding always goes down; tab exact, chip K/M) ----------
def f1(x):
    v = math.floor(x * 10 + EPS) / 10
    return str(int(v)) if v == int(v) else f"{v:.1f}"
def exact(n): return f"{math.floor(n + EPS):,}"
def chipnum(n):
    if n < 10_000: return str(math.floor(n + EPS))
    if n < 100_000: return f1(n / 1000) + "K"
    if n < 1_000_000: return f"{math.floor(n / 1000 + EPS)}K"
    if n < 10_000_000: return f1(n / 1e6) + "M"
    return f"{math.floor(n / 1e6 + EPS)}M"
def rate(n, chip=False): return (f1(n) if n < 10 else (chipnum(n) if chip else exact(n))) + "/s"
def pct(x):
    p = x * 100
    if p <= 0: return "0%"
    if p < 1:
        v = round(p * 100) / 100
        return "<0.01%" if v == 0 else f"{v:g}%"
    v = math.floor(p * 10 + EPS) / 10
    return (str(int(v)) if v == int(v) else f"{v:.1f}") + "%"
def dur(s):
    if not math.isfinite(s): return "never"
    s = math.floor(s)
    if s < 60: return f"{s}s"
    if s < 3600: return f"{s // 60}m"
    if s < 86400: return f"{s // 3600}h {(s % 3600) // 60}m"
    return f"{s // 86400}d"
def secs(s): return "–" if s is None else (f"{round(s * 1000)}ms" if s < 1 else dur(s))
def permin(t):
    m = abs(t) * 60
    return f1(m) if m < 10 else exact(m)

# ---------- readings from the raw answers ----------
KINDS = [
    ("waitingTrend", lambda q: q.startswith("deriv(") and "pipeline_queue_depth" in q),
    ("memoryTrend", lambda q: q.startswith("deriv(") and "pipeline_container_memory_bytes" in q),
    ("waiting", lambda q: "pipeline_queue_depth" in q),
    ("consumers", lambda q: "pipeline_queue_consumers" in q),
    ("queueWaitP95", lambda q: "pipeline_queue_wait_seconds_bucket" in q),
    ("workP95", lambda q: "histogram_quantile" in q and "consumer_duration" in q),
    ("workAvg", lambda q: "consumer_duration_seconds_sum" in q),
    ("parked15", lambda q: 'disposition="parked"' in q),
    ("requeued15", lambda q: 'disposition="requeued"' in q),
    ("consumed15", lambda q: "messages_consumed_total" in q and "[15m]" in q),
    ("handled", lambda q: "messages_consumed_total" in q and "[1m]" in q),
    ("failed15", lambda q: 'outcome!="accepted"' in q),
    ("sends15", lambda q: "messages_produced_total" in q and "[15m]" in q),
    ("out", lambda q: "messages_produced_total" in q and "[1m]" in q),
    ("deadLetter", lambda q: "pipeline_deadletter_depth" in q),
    ("restarts15", lambda q: "pipeline_process_start_timestamp_seconds" in q),
    ("gate", lambda q: "pipeline_gate_open_ratio" in q),
    ("copies", lambda q: q.startswith("count by")),
    ("memoryLimit", lambda q: q.startswith("pipeline_container_memory_limit_bytes")),
    ("memory", lambda q: q.startswith("pipeline_container_memory_bytes")),
]
def kind(q):
    for k, f in KINDS:
        if f(q): return k
    return None

def mine(series, pid):
    m = series["metric"]
    return m.get("processorId") == pid or m.get("queue") == f"processor-{pid}"

def num(v):
    x = float(v)
    return x

def readings(answers, pid):
    raw = {}
    for q, res in answers.items():
        k = kind(q)
        if k is None or res is None: continue
        raw[k] = [s for s in res if mine(s, pid)]
    r = {}
    def single(k, default=0.0, keep_nan=False):
        s = raw.get(k, [])
        if not s: return default
        v = num(s[0]["value"][1])
        if math.isnan(v): return None if keep_nan else default
        return v if math.isfinite(v) else (v if keep_nan else default)
    for k in ["waiting", "consumers", "waitingTrend", "handled", "out", "parked15", "requeued15", "consumed15",
              "failed15", "sends15", "deadLetter", "restarts15", "copies"]:
        r[k] = single(k)
    r["workAvg"] = single("workAvg", None, True)
    if r["workAvg"] is not None and not math.isfinite(r["workAvg"]): r["workAvg"] = None
    r["workP95"] = single("workP95", None, True)
    if r["workP95"] is not None and not math.isfinite(r["workP95"]): r["workP95"] = None
    q95 = single("queueWaitP95", None, True)
    r["queueWaitP95"] = None if q95 is None else min(q95, 300.0)
    g = raw.get("gate", [])
    r["gateOpen"] = None if not g or math.isnan(num(g[0]["value"][1])) else num(g[0]["value"][1]) > 0
    # memory: the copy with the highest memory / limit (spec 4.4)
    key = lambda s: s["metric"].get("service_instance_id")
    lim = {key(s): num(s["value"][1]) for s in raw.get("memoryLimit", [])}
    tr = {key(s): num(s["value"][1]) for s in raw.get("memoryTrend", [])}
    best = None
    for s in raw.get("memory", []):
        m = num(s["value"][1]); l = lim.get(key(s))
        rank = (1, m / l) if l and l > 0 else (0, m)
        if best is None or rank > best[0]: best = (rank, m, l if l and l > 0 else None, tr.get(key(s), 0.0))
    r["memory"], r["memoryLimit"], r["memoryTrend"] = (best[1], best[2], best[3]) if best else (None, None, 0.0)
    r["memCopiesSeen"] = len(raw.get("memory", []))
    return r

# ---------- expected tab text (spec 4.5, 6.2) ----------
def expected(r):
    W, H, T, C, A = r["waiting"], r["handled"], r["waitingTrend"], r["consumers"], r["workAvg"]
    e = {}
    e["Wait for a new message"] = ("≈ 0s" if W <= 0 else ("never" if H <= 0 else f"≈ {dur(W / H)}"),
                                   "0 waiting" if W <= 0 else f"{exact(W)} waiting ÷ {rate(H)}")
    if W <= 0: em = ("empty", "nothing waiting")
    elif T < 0: em = (f"≈ {dur(W / -T)}", f"shrinking {permin(T)}/min")
    else: em = ("never", f"growing {permin(T)}/min · arriving faster than handled" if T > 0 else "not shrinking")
    e["Backlog empties in"] = em
    arr = H + T
    e["Keeping up"] = (pct(H / arr) if arr > 0 else "–", f"handled {rate(H)} · arriving {rate(max(0, arr))}")
    cap = C / A if A else None
    busy = H / cap if cap else None
    e["Busy"] = (pct(busy) if busy is not None else "–",
                 f"{exact(C)} consumer{'' if C == 1 else 's'} · work avg {secs(A)} · capacity {rate(cap) if cap is not None else '–'}")
    c15 = r["consumed15"]; s15 = r["sends15"]
    e["Parked"] = (f"{exact(r['parked15'])} of {exact(c15)} · {pct(r['parked15'] / c15 if c15 > 0 else 0)}", f"dead-letter {exact(r['deadLetter'])}")
    e["Failed sends"] = (f"{exact(r['failed15'])} of {exact(s15)} · {pct(r['failed15'] / s15 if s15 > 0 else 0)}", f"out {rate(r['out'])}")
    m, l, mt = r["memory"], r["memoryLimit"], r["memoryTrend"]
    if m is None or l is None: mem = "–"
    else:
        mem = f"{pct(m / l)} · " + ("steady" if mt <= 0 else f"full in ~{dur(max(0, (l - m) / mt))}")
    n = r["copies"]
    e["Memory"] = (mem, "–" if m is None else f"largest of {exact(n)} cop{'y' if n == 1 else 'ies'} · {exact(m / 2**20)} / {'–' if l is None else exact(l / 2**20)} Mi")
    e["Restarts"] = ("none" if r["restarts15"] <= 0 else f"{exact(r['restarts15'])}×", "in the last 15 min")
    e["Gate"] = ("–" if r["gateOpen"] is None else ("open" if r["gateOpen"] else "shut"), None)
    arrow = (" ↑" if T > 0 else " ↓" if T < 0 else "") if W > 0 else ""
    qw = "–" if r["queueWaitP95"] is None else ("over 5m" if r["queueWaitP95"] >= 300 else secs(r["queueWaitP95"]))
    e["RAW"] = [f"waiting {exact(W)}{arrow} · consumers {exact(C)}", f"in {rate(H)} · out {rate(r['out'])}",
                f"queue wait p95 {qw} · work p95 {secs(r['workP95'])}"]
    e["copiesLine"] = f"{exact(n)} cop{'y' if n == 1 else 'ies'} running"
    # problems (spec 6.3) -> those rows first
    probs = []
    if em[0] == "never": probs.append("Backlog empties in")
    if arr > 0 and H / arr < 1 and T > 0 and W > 0: probs.append("Keeping up")
    if busy is not None and busy >= 1 - 1e-9 and W > 0: probs.append("Busy")
    if r["parked15"] > 0 or r["deadLetter"] > 0: probs.append("Parked")
    if r["failed15"] > 0: probs.append("Failed sends")
    if m is not None and l is not None and mt > 0: probs.append("Memory")
    if r["restarts15"] > 0: probs.append("Restarts")
    if r["gateOpen"] is False: probs.append("Gate")
    base = ["Keeping up", "Busy", "Parked", "Failed sends", "Memory", "Restarts", "Gate"]
    e["order"] = [x for x in base if x in probs] + [x for x in base if x not in probs]
    e["problems"] = probs
    # chip (spec 5.3-5.5)
    if W <= 0 and H <= 0: tw = th = "grey"
    else:
        tw = "red" if W > 0 and T > 0 else "green"
        th = "red" if H <= 0 and W > 0 else "green"
    e["chip"] = (chipnum(W), rate(H, chip=True), tw, th)
    return e

# ---------- actual tab text ----------
LABELS = ["Keeping up", "Busy", "Parked", "Failed sends", "Memory", "Restarts", "Gate"]
def parse(tab):
    lines = [l.strip() for l in tab.split("\n") if l.strip()]
    a = {}
    for lab in ["Wait for a new message", "Backlog empties in"] + LABELS:
        if lab in lines:
            i = lines.index(lab)
            a[lab] = (lines[i + 1], lines[i + 2] if lab != "Gate" else None)
    a["order"] = [l for l in lines if l in LABELS]
    i = lines.index("RAW NUMBERS") if "RAW NUMBERS" in lines else None
    a["RAW"] = lines[i + 1:i + 4] if i is not None else []
    a["copiesLine"] = next((l.split(" · ")[0] for l in lines if "running" in l and "cop" in l), None)
    a["live"] = next((l for l in lines if l.startswith("METRICS")), None)
    a["rank"] = next((l for l in lines if "slowest" in l.lower()), None)
    return a

def waits_all(answers):
    """wait for a new message of every processor in the answers (for the rank)."""
    ids = set()
    for res in answers.values():
        for s in res or []:
            m = s["metric"]
            if "processorId" in m: ids.add(m["processorId"])
    out = {}
    for pid in ids:
        r = readings(answers, pid)
        W, H = r["waiting"], r["handled"]
        out[pid] = 0 if W <= 0 else (W / H if H > 0 else math.inf)
    return out

def ordinal(n):
    return f"{n}{'th' if 11 <= n % 100 <= 13 else {1: 'st', 2: 'nd', 3: 'rd'}.get(n % 10, 'th')}"

# ---------- compare ----------
fails, checks, notes = 0, 0, []
for c in caps:
    if not c.get("tab"): notes.append(f"{c['at']}: no tab"); continue
    r = readings(c["answers"], P); e = expected(r); a = parse(c["tab"])
    bad = []
    for lab in ["Wait for a new message", "Backlog empties in"] + LABELS:
        checks += 1
        ev, es = e[lab]; av = a.get(lab)
        if av is None: bad.append(f"{lab}: missing"); continue
        if av[0] != ev or (es is not None and av[1] != es):
            bad.append(f"{lab}: acto={av} spec={(ev, es)}")
    for x, y in zip(a["RAW"], e["RAW"]):
        checks += 1
        if x != y: bad.append(f"RAW: acto='{x}' spec='{y}'")
    checks += 1
    if a["order"] != e["order"]: bad.append(f"row order: acto={a['order']} spec={e['order']} (problems {e['problems']})")
    checks += 1
    if a["copiesLine"] != e["copiesLine"]: bad.append(f"copies: acto={a['copiesLine']} spec={e['copiesLine']}")
    if WF and a["rank"]:
        checks += 1
        waits = waits_all(c["answers"])
        mineW = waits.get(P)
        best = None
        for wname, steps in WF.items():
            if P not in steps: continue
            ws = [waits[s] for s in steps if s in waits]
            if len(ws) < 2: continue
            place = 1 + sum(1 for v in ws if v > mineW)
            if best is None or place < best[0] or (place == best[0] and len(ws) > best[1]): best = (place, len(ws), wname)
        if best:
            exp = (f"Slowest of {best[1]} steps in {best[2]}" if best[0] == 1 else f"{ordinal(best[0])} slowest of {best[1]} steps in {best[2]}")
            if a["rank"] != exp: bad.append(f"rank: acto='{a['rank']}' spec='{exp}'")
    ch = c.get("chip")
    if ch:
        checks += 1
        tw = ch["waitingCls"].split("tone-")[-1]; th = ch["handledCls"].split("tone-")[-1]
        actual = (ch["waiting"].replace(" ↑", "").replace(" ↓", "").strip(), ch["handled"].strip(), tw, th)
        if actual != e["chip"]: bad.append(f"chip: acto={actual} spec={e['chip']} (dist {ch['dist']}px)")
        arrow = (" ↑" if r["waitingTrend"] > 0 else " ↓" if r["waitingTrend"] < 0 else "") if r["waiting"] > 0 else ""
        if arrow and arrow.strip() not in ch["waiting"]: notes.append(f"{c['at'][11:19]} chip has no arrow '{arrow.strip()}' (waiting {ch['waiting']}) - spec 5.3/5.4 shows arrows")
    fails += len(bad)
    stamp = c["at"][11:19]
    summary = f"W={r['waiting']:g} H={r['handled']:.3f} T={r['waitingTrend']:.4f} C={r['consumers']:g} A={r['workAvg']} mem={r['memory']} lim={r['memoryLimit']} copies={r['copies']:g}/{r['memCopiesSeen']}"
    print(f"{stamp} {'OK ' if not bad else 'BAD'} {a['live']} | {summary}")
    for b in bad: print("      -", b)
print(f"== {len(caps)} readings, {checks} checks, {fails} mismatches")
for n in notes: print("   note:", n)
