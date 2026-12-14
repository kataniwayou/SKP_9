# Handover 2026-12-14: build the Acto Metrics overlay

**Branch:** feature/acto. The design is finished and approved; the plan is built (see Status below).
**Next action:** run the plan with **superpowers:subagent-driven-development**. The user chose this: a fresh implementer for each task, a reviewer after each one, then a review of the whole branch.

## Status: built (all 11 tasks)

**Commits:** `fb6d785b..9eb0e087` plus the Task 11 commits after it. Whole check passed: 110 test files, 1355 tests, `tsc --noEmit` and `npm run build` clean, on the working tree and on a clean checkout of HEAD.

**Changed after review:**
- `PROMETHEUS_URL` is the fully qualified `http://prometheus.skp.svc.cluster.local:9090` (nginx's variable `proxy_pass` needs it); the spec says so in §4.1.
- Metrics is effective only while Prometheus is ready.
- Ruling R13: a Metrics tab opened before its first reading writes its conclusion once, on the first live reading.
- `keepingUp` needs `waiting > 0`.
- The wait sparkline pairs its points by timestamp.
- The conclusion block writes under React StrictMode (`npm run dev`).

**Remaining:** deploying to dev waits for the user's approval: `kubectl apply -f k8s/47-acto.yaml` plus the Acto image rollout. Then check live:
- `/prom/-/ready` from the acto pod returns 200.
- The metric names, including queue-wait p95, select by `processorId`.
- The Entrance chip's 6px gap against a real handle.

## Read these first

- **Plan:** `docs/superpowers/plans/2026-12-14-acto-metrics-overlay.md` (11 tasks, committed in `e51e6982`)
- **Spec:** `docs/superpowers/specs/2026-12-14-acto-metrics-overlay-design.md`
- **Discussion and rulings:** `docs/HANDOVER-2026-12-14-acto-metrics-layer.md`
- **Mock:** https://claude.ai/artifact/KQ2cx9iBq9EjE3hzQFJp9s (artboards D, Entrance chip states, Entrance chip · every placement, Metrics tab · find the problem)

## Rulings made after the plan was written

- **Parked and dead-letter messages:** shown in the Inspector's Metrics tab only. Step cards get no stripe, and the spec says so in §5.4. No plan task is affected.
- **Rounding:** durations round down, so 1,000 waiting at 0.1/s reads `≈ 2h 46m`, not the mock's 2h 47m. The user has been told.

## Rules for the build

- **Where to work:** in the main checkout `SK_P11`, around the user's uncommitted edits. Don't create sibling worktree folders.
- **What to commit:** only the files each task names.
- **Dev:** deploying to dev waits for the user's approval (Task 11, Step 4).
- **Facts already checked:**
  - Metric resolution is 15 s: processors export every 10 s and Prometheus scrapes every 15 s.
  - The Prometheus service is `prometheus:9090` (`k8s/21-prometheus.yaml`).
  - Metrics carry `processorId`. The work queue is `processor-{processorId}`.
- **Acto names the plan relies on** (`src/Acto`):
  - Board: `src/shell/ShowMenu.tsx`, `escapeBelongsElsewhere` (`src/shell/escape.ts`), `StepCard` (`src/board/nodes/StepCard.tsx`), `STEP_W` 210 and `STEP_H` 92 (`src/board/geometry.ts`)
  - Inspector: `processorTabsOf` and `ChildId` (`src/inspector/tabs.ts`)
  - Live state and chat: `useWorkflowStatus` (`src/live/LiveContext.tsx`), `modelOf` and `requestTurn` (`src/chat/kimi.ts`)
  - Tests: `scriptedAi` and `memoryStorage` (`src/test/`)
  - An unsaved draft step has `updatedAt === null` on its board row.
- **Unrelated edit not to commit:** `k8s/43-processor-analyst.yaml`. Leave it alone.
