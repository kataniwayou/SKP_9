# Handover 2026-12-14: Acto overlay layers (Metrics first)

**Mode:** discussion only. Nothing is designed, planned or built. The user's rule: no modification without approval.
**Branch:** feature/acto. Nothing in the repo changed in this session apart from this file, which is not committed.
**Memory:** `acto-layers-overlay.md` holds the same rulings in short form.

## The idea

Acto gets map-style layers, like Google Maps:

- **Design** is the base layer and is always on. It is today's board.
- **Metrics** is an optional overlay. (A **Logs** overlay was discussed and then dropped; see Next.)

## Rulings (user, 2026-12-14)

### Every overlay

1. **Overlays block nothing.** The operator keeps full design ability with them on: edit, copy, delete, wire, push, Start/Stop, drag.
2. **Saved state only.** Overlays show only what is saved and running in the DB:
   - unpushed draft steps get no data
   - ghosts that are still saved and running keep their data
   - saved but stopped workflows show nothing
3. **Availability:** an overlay can be turned on only if its backend is configured (Prometheus for Metrics, Elasticsearch for Logs).
4. **Polling:** each overlay is fed by periodic polls. A failed poll makes that moment's data **stale**: the last values are kept, marked stale, and motion stops.
5. **Look:** an overlay is a quiet help, not a burden. No blinking. It has three data states: live, stale, no data.
6. **Interval:** each overlay has its own poll interval, set in the **Layers ▾** menu beside its tick. It is kept in localStorage per browser and defaults to 15s.

### Metrics overlay

7. **Inspector:** a **Metrics sub-tab under Processor**, after Input schema / Output schema / Config schema. It is **not** a top-level tab.
   - It holds all the numbers: throughput, refused/dead-letter, waiting, latency p95 with "est. wait ≈ depth ÷ rate", memory against its limit, and an "Also" line (gate, restarts, refused sends).
   - Ruled for the tab (user, 2026-12-14):
     - **Exact numbers:** no K/M shortening in the tab; that's for the chip only.
     - **Several copies:** throughput and waiting add up across the processor's running copies. Memory shows the **largest copy** ("Memory · largest of 3 copies").
     - **Out rate added:** Throughput reads `in 9.8/s · out 9.6/s`. Out is the rate of `pipeline.messages.produced` with `outcome=accepted`. "Failed sends" is the other outcomes (unroutable, transient, refused) and sits under it with "acked %".
     - **15-minute window:** for the sparklines and for counted things ("Refused · last 15 min", "restarts in 15 min"). Dead-letter depth stays a running total.
     - **Goal (user, 2026-12-14): the tab is there to find problems at a glance.** There are no numeric limits. Each row is a time or a share compared with something: arrival rate, capacity, limit, the last 15 minutes, or the other steps in the workflow. No means are shown; averages are used only inside calculations, such as capacity. There's no 24-hour "normal" baseline for now.
       - Rows: **Wait for a new message** (waiting ÷ consume rate, so 1000 at 0.1/s ≈ 2h 47m), **Backlog empties in** (waiting ÷ how fast the queue shrinks, or "never · growing N/min"), Keeping up (handled ÷ arriving), Busy (rate ÷ (consumers ÷ avg work time)), Parked and Failed sends (share of all messages), Memory (% of limit, "full in" or steady), Restarts, Gate. Bottleneck line: "Slowest of N steps in <workflow>". Raw numbers go at the bottom as evidence.
       - Arrival rate is derived: consumed rate plus how fast the waiting count changes.
       - Red is used only when the direction is wrong: growing, falling behind, full, anything parked or failed. It is not tied to a value.
       - The queue-wait histogram's top bucket is 300s, so its p95 above that reads "over 5m".
       - Mock artboard: "Metrics tab · find the problem" (`MetricsTab.dc.html`), with a problem step and a healthy step side by side. Board D's Inspector still shows the older list.
     - **Conclusion at the bottom (user, 2026-12-14):** written by **Acto's own chat model** (Kimi, through the chat's `KIMI_*` settings), not by fixed rules in code.
       - It is a conclusion about the **processor**, so it covers every workflow and step that uses that processor.
       - **The Analyst processor has nothing to do with this.** It belongs to the workflow business, not to Acto's framework metrics. Acto doesn't read its reports or memory.
       - Code still decides what is a problem (the rows and red dots). The model only explains the cause and suggests what to do.
       - **Ruled (user, 2026-12-14):**
         - The model works **only from the tab's readings**. It has no tools of its own for querying Prometheus.
         - It writes the conclusion **when the tab is activated**. While the tab stays open, the conclusion is **never refreshed automatically**.
         - The operator refreshes it with a **Refresh** button. It sends the current readings to the chat model and replaces the conclusion text with the answer. It does **not** open the chat pane.
         - The button is not called "Ask chat", because Output's "Ask chat" does something different: it sends the line into the chat pane.
         - A **timestamp** shows when the conclusion was last refreshed (`updated 12:01:10 · 3 min ago`).
         - **Kept (user, 2026-12-14):** an amber hint, `readings have changed since this was written`, appears when the readings move after the conclusion was written. It's only a hint and refreshes nothing.
       - States in the mock: writing… (placeholder bars) and chat not available (the chat's own error, with **Try again**).
     - **Stale and no data (user, 2026-12-14):** the tab follows the chip's states.
       - **Stale:** the header reads `STALE SINCE hh:mm:ss`, every value stays as last read but turns grey, sparklines stop, and red dots go. The conclusion stays, greyed, and Refresh is disabled until a live reading arrives (user approved, 2026-12-14).
       - **No data:** `–` for each value with "no reading for this processor", no ranking, and no model call ("No conclusion: there are no readings to explain").
     - **Board D's Inspector** now shows the new tab for file-fetcher, the selected step (41 waiting at 9.8/s, 7 parked). The panel scrolls. The proposal is that the tab follows the chip's states, with grey values, a `STALE SINCE hh:mm:ss` header, and `–` for no data.
8. **On the board:** at most **two numbers**, in one chip at each step's **entrance**:
   - **waiting** (`pipeline.queue.depth`, with a ↑/↓ trend arrow)
   - **consumed per second** (rate of `pipeline.messages.consumed`)
   - The chip is shown **once per step**, not once per incoming wire. On a first step it sits on the line from the workflow triangle.
9. **Chip colour:** the chip's **frame never changes** (white, border #C9CCD6). Only the numbers are coloured:
   - green: healthy
   - red: bad (waiting rising; rate 0 while work waits)
   - grey: idle, stale or no data
10. **Parked / dead-letter** messages are not on the chip. They go to the card's status stripe and the Inspector.

## Facts checked

- **Metrics carry no step or workflow labels.** Their labels are `service.name`, `service.instance.id` and `queue`, and the work queue is `processor-{processorId}`. So the numbers are **per processor**, and every step using a processor shows the same ones.
  - Sources: `src/Messaging.Transport/QueueDepthMetrics.cs`, `IngressMetrics.cs`, `EgressMetrics.cs`, `ContainerMemoryMetrics.cs`, `src/BaseConsole.Core/Messaging/DeadLetterDepthMetrics.cs`.
- **Queue depth probe:** every processor checks it every 10s (`BaseProcessorServiceCollectionExtensions.cs:300`). It counts messages ready, not unacked, which is accurate only because prefetch = 1.
- **Dead-letter depth:** checked on a 5-minute backstop, and woken immediately when something is parked.
- **Live Acto (dev, port 18083):**
  - Running wires already animate (`wire-flow`, dashed 7 4), so the overlay must not add a second flow animation.
  - Picking a step already opens the Copy · Delete toolbar above the card, so nothing else can go there.

## Mock

https://claude.ai/artifact/KQ2cx9iBq9EjE3hzQFJp9s (slug `94fb99d1-841f-4e20-8d78-11e711945cc6`, version `1797233693-5c13`). It is a Design canvas made in Acto's real style, copied from the live app: Inter Tight / IBM Plex Mono, cards, running ring, wires, Inspector.

Page 1 has:
- **D** (`project/D.dc.html`): the chosen design. Board with entrance chips and Inspector › Processor › Metrics.
  - Its three explanatory notes were removed (user, 2026-12-14).
  - The user moved the board panel to (60, 39) by hand; keep that.
- **Entrance chip states** (`project/ChipStates.dc.html`): a gallery with Keeping up, Draining, Falling behind, Nobody consuming, Idle, Stale, No data, Large numbers, plus the "no chip" cases (unsaved draft, workflow stopped).

Page 2 has the user's own empty "Artboard 1". Leave it.

**Editing the mock:**
- Read the live files with `read_file` before changing them. The user edits the canvas by hand.
- My generator was in the session scratchpad (`metrics-mock/gen.py`) and may be gone, so treat the artifact files as the source.

## Questions answered (user, 2026-12-14)

1. **Falling behind:** only the waiting number turns red. The rate stays green. The rate still turns red when it is 0 while work waits, as rule 9 says.
2. **Unruled states:** keep Draining, Idle and No data.
3. **Board notes:** the three explanatory notes on D are removed.
4. **Moving the chip up:** the 60px cut-off is confirmed.

## Still open

- **Stale chip:** with a fixed frame, stale differs from idle only by grey last values. Is that enough, or should the chip add a small mark, such as a clock icon?

## Next

- **Logs overlay:** dropped (user, 2026-12-14). It will not be designed or added to Acto. Metrics is the only overlay, so the Elasticsearch part of rule 3 no longer applies.
- **Chip shape:** ruled (user, 2026-12-14): the numbers are **always stacked**, whatever the gap. There is no one-line chip. Rule 8's chip is a 50px-wide chip with waiting on top and consumed/s below, placed 6px before the step's entrance handle. It does not stretch to fit the gap, and nearby chips do not share a size. The mock was changed to match: D, the chip-state gallery, and the "Chips between close cards" artboard.
  - **Too close** (ruled, user 2026-12-14): when the gap between two cards is under about 60px, the chip moves up to the upper side between the cards. It is centred on the gap, 6px above the higher card, with a thin line down to the wire. The user confirmed the 60px cut-off.
  - **Number format** (ruled, user 2026-12-14): numbers under 10,000 show in full (`9999 ↑`, `840/s`). From 10,000 they shorten with a **capital K** or M: 10,000–99,999 as K with one decimal (`10K`, `12.4K`), 100,000–999,999 as K with no decimal (`124K`), and 1,000,000 and up as M (`1.2M`). It applies to the waiting count and to the rate. The one-decimal-rounded-down and drop-`.0` details are mine. The chip gallery's "Number format" row shows it.
  - The mock's artboard "Entrance chip · every placement" (file `CloseCards.dc.html`) shows eight cases: a wide gap, a close gap, too close, too close with cards at different heights, the first step, two wires in, cards at different heights, and too close with the step selected (the Copy · Delete toolbar stays over the card and clear of the chip).
- **Spec written (2026-12-14):** `docs/superpowers/specs/2026-12-14-acto-metrics-overlay-design.md`. It isn't committed. The stale chip stays grey only, with no clock mark (user). Plan: `docs/superpowers/plans/2026-12-14-acto-metrics-overlay.md`. Build handover: `docs/HANDOVER-2026-12-14-acto-metrics-build.md` (subagent-driven; parked shows in the Inspector only).
