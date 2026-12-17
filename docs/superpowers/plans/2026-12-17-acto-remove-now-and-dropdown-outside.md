# Acto Remove-in-one-step + dropdown outside click — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** a Remove on every Delete toolbar that deletes the item in BaseAPI at once (one confirm, no ghost, no Push), ghost Remove renamed Dismiss, and Layers / Show ▾ closing on any outside pointerdown.

**Architecture:** `removeNow` (new `src/design/removeNow.ts`) diffs base against `deletePicks(base, picks)`, applies just that through `api.applyModel`, then `store.dropRemoved(fn)` takes the item off the base and every undo state (cause `other`), and the ghosts that made are dismissed. The toolbar and selection bar gain Remove with an inline confirm held in App state.

**Tech Stack:** React 19, TypeScript, Vitest, Playwright (headed via `scripts/e2e-watch.mjs`).

**Spec:** `docs/superpowers/specs/2026-12-17-acto-remove-now-and-dropdown-outside-design.md`

## Global Constraints

- Confirm copy: `Remove <kind> <name> from BaseAPI now? <What goes with it> go too. This cannot be undone.` (the middle sentence only when something goes with it).
- Success line: `Removed <kind> <name> from BaseAPI` (ok). Refusal lines use `failLine` with `what: 'Remove refused'`.
- Remove is offered only for items BaseAPI holds (in `store.base()`); disabled on a workflow that is not `stopped`, title `Stop the workflow first`.
- Ghost toolbar and selection bar: `Restore · Dismiss`.
- Commit only own hunks: `App.tsx`, `App.test.tsx` carry the user's unstaged ActoApi rename.

## Review Focus

- Remove while other unsaved edits exist: those stay unsaved, Push count unchanged (unit test in Task 1, e2e in Task 4).
- An item with its own unsaved edit (renamed, then Remove): removed all the same; no conflict line (Task 1).
- BaseAPI refuses: board untouched, red line, no ghost (Task 1).
- Picking another item while the confirm shows cancels it (Task 2).
- Click on the board with Layers / Show open closes them (Task 3, e2e Task 4).

---

### Task 1: removeNow and store.dropRemoved

**Files:** Create `src/design/removeNow.ts`, `src/design/removeNow.test.ts`; Modify `src/design/boardStore.ts` (add `dropRemoved`), `src/board/picks.ts` (add `removeQuestion`, `heldByBase`).

**Interfaces — Produces:**
- `BoardStore.dropRemoved(fn: (b: BoardState) => BoardState): void` — fn on base and every history state, cause `'other'`, draft written.
- `heldByBase(p: Pick, base: BoardState): boolean` (exported `exists` on base; ghosts/processors false).
- `removeQuestion(picks: readonly Pick[], b: BoardState): string` and `removedLine(picks, b): string`.
- `removeNow(api, store, output, ghosts, picks, status): Promise<'refused' | 'removed'>`.

- [ ] Tests: removes a saved step with its wires and payloads: applyModel gets only delete ops; base and present lose it; another unsaved rename stays unsaved; no ghost of it. Refused result: board unchanged, `Remove refused` line. Running workflow: refused with `… is running — stop it first`, no request. Renamed-then-removed step: gone, no conflict.
- [ ] Implement; run `npx vitest run src/design/removeNow.test.ts`; commit.

### Task 2: Toolbar, selection bar, confirm, Dismiss

**Files:** Modify `src/board/Toolbar.tsx`, `src/board/selectionBar.ts`, `src/board/SelectionBarView.tsx`, `src/board/nodes/boardContext.ts` (ToolbarItem `title?`), `src/board/ItemToolbar.tsx`, `src/App.tsx`; tests alongside.

- `ToolbarDeps` gains `held(p): boolean`, `confirming(p): string | null` (the question), `askRemove(p)`, `removeNow(p)`, `cancelRemove()`.
- Confirming → `[note question, Remove (danger), Cancel]`. Bar: `removeNow` flag = `del` and every pick held; `SelectionBar` takes `confirm?: { text; yes; no }`.
- App: `confirmKey` state (pickKey or `'bar'`), cleared when picks change.
- [ ] Update Toolbar / SelectionBar / App tests (labels now include Remove; ghost Dismiss); add confirm → Cancel and confirm → Remove tests; run vitest; commit.

### Task 3: Dropdowns close on any outside pointerdown

**Files:** `src/shell/LayersMenu.tsx`, `src/shell/ShowMenu.tsx` (+ tests): `pointerdown` capture listener, like `ChangesMenu`.
- [ ] Test: a pointerdown on an element that stops propagation still closes each menu; run; commit.

### Task 4: Headed e2e

**Files:** Create `e2e/regression/34-remove-now.spec.ts`; update existing specs' ghost `Remove` → `Dismiss` and toolbar label lists.
- [ ] Each kind (workflow, step, cache, wire, entry, cache line, orphan schema, selection of two): Remove → confirm → BaseAPI lacks the row, no ghost, a separate unsaved rename keeps Push · 1; Cancel keeps it; never-pushed item has no Remove; ghost Dismiss; Layers / Show close on a board click.
- [ ] Run headed: `node scripts/e2e-watch.mjs e2e/regression/34-remove-now.spec.ts` + touched specs; commit.
