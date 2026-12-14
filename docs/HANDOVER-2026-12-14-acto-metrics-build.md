# Handover 2026-12-14: build the Acto Metrics overlay

**Branch:** feature/acto. The design is finished and approved; nothing is built yet.
**Next action:** run the plan with **superpowers:subagent-driven-development**. The user chose this: a fresh implementer for each task, a reviewer after each one, then a review of the whole branch.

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
