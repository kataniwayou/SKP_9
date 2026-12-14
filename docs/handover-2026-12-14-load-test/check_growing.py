"""Round 2: checks A and B of docs/HANDOVER-2026-12-14-load-test-round2.md against the Playwright captures.
Recomputes 'growing' from the captured raw answers with the 12-14 rule
(waiting > 0 and trend > 0 and (rise > 0 or rise unknown)), and checks that the chip arrow, the chip colour,
the tab's raw 'waiting' line and the 'Backlog empties in' row all agree with it and with each other.
Usage: check_growing.py caps.json processorId"""
import json, re, sys
caps = json.load(open(sys.argv[1], encoding="utf-8")); P = sys.argv[2]; Q = f"processor-{P}"
def pick(ans, test):
    for q, v in (ans or {}).items():
        if test(q):
            for r in v or []:
                if r["metric"].get("queue") == Q: return float(r["value"][1])
            return None
    return None
n = bad = 0; seen = {}
for c in caps:
    a, tab, chip = c.get("answers"), c.get("tab") or "", c.get("chip")
    if not a or not chip: continue
    W = pick(a, lambda q: q.startswith("max by (queue)(last_over_time(pipeline_queue_depth")) or 0
    T = pick(a, lambda q: q.startswith("deriv(") and "pipeline_queue_depth" in q) or 0
    R = pick(a, lambda q: "offset 4m" in q and "pipeline_queue_depth" in q)
    growing = W > 0 and T > 0 and (R is None or R > 0)
    arrow = " ↑" if growing else (" ↓" if W > 0 and T < 0 else "")
    chip_up = "↑" in chip["waiting"]; chip_red = "tone-red" in chip["waitingCls"]
    m = re.search(r"RAW NUMBERS\nwaiting ([\d,]+)( [↑↓])?", tab); raw_up = bool(m and m.group(2) == " ↑")
    backlog = re.search(r"Backlog empties in\n(.*)\n(.*)\n", tab); bl = (backlog.group(1) + " · " + backlog.group(2)) if backlog else "?"
    tab_growing = "growing" in bl
    errs = []
    if chip_up != chip_red: errs.append("chip ↑ without red (or red without ↑)")
    if raw_up != tab_growing: errs.append("tab raw ↑ disagrees with Backlog row")
    if chip_up != raw_up: errs.append("chip arrow disagrees with tab raw arrow")
    if chip_up != growing: errs.append(f"chip ↑={chip_up} but rule says growing={growing}")
    n += 1; bad += bool(errs)
    seen[bl] = seen.get(bl, 0) + 1
    if errs: print(c["at"][11:19], f"W={W:g} T={T:.3f} R={R}", chip["waiting"], chip["waitingCls"], "|", bl, "|", "; ".join(errs))
print(f"{sys.argv[1]}: {n} readings, {bad} with a disagreement; backlog rows seen: {seen}")
