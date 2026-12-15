# Acto top bar strip Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restyle Acto's top bar into proposal B: a View group left, a Changes group right, an amber Conflicts group while
rows conflict, and a theme icon far right, all with one button style.

**Architecture:** `Shell` lays out the bar: brand, `.tb-grp.view` (Layers, Show, Board only), a spacer, then
`.topbar-actions` holding what App passes (conflicts group, changes group, theme icon). Buttons keep their components
and handlers; only markup, classes and CSS change, plus Push disabled during conflicts.

**Tech Stack:** React 19 + TypeScript, Vitest + Testing Library, Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-15-acto-topbar-strip-design.md`

## Global Constraints

- One style: 28px buttons, padding 0 10, radius 6, 12.5px `--sans` 500, 14px stroke icon. Groups: `--card`, 1px `--line`, radius 9, padding 3, gap 2.
- On = `--accent-soft` background + accent ink. Only Push is solid accent, and only when it can push.
- Counts are `.n` pills (grey; white inside solid Push; red only for orphan schemas). A visually hidden " · " precedes each pill.
- Accessible names unchanged: "Push", "Push · N", "Layers · N" (Layers at 0 = "Layers"), "Board only" / "Restore layout", theme "Dark" / "Light".
- No action added, removed or changed, except Push disabled while `stale().length > 0`.

## Review Focus

- Dark theme: groups, on-fill and amber group must use theme tokens, not light hexes. Check in the dark theme by eye (e2e shell `lightSurfaces` covers panels).
- Narrow window: the bar wraps (`flex-wrap`), and groups must not overflow. Check at 900px by eye.
- Board only "Restore layout" keeps the on look and its icon. Shell.test already pins the label.
- Push during conflicts: disabled, with a title telling the user to settle them first. Pinned by a SaveButton unit test (Task 2).
- Keyboard: every control stays a real `<button>` with a focus ring, and the icon-only theme button has an aria-label.

---

### Task 1: View group, pill counts, theme icon (Shell, LayersMenu, ShowMenu, CSS)

**Files:** Modify `src/shell/Shell.tsx`, `src/shell/LayersMenu.tsx`, `src/shell/ShowMenu.tsx`, `src/shell/shell.css`, `src/app.css`; new `src/shell/icons.tsx`.
Tests: `src/shell/LayersMenu.test.tsx`, `src/shell/Shell.test.tsx`.

**Interfaces:**
- Produces: `icons.tsx` exports `Icon({ d, small? }: { d: string | string[]; small?: boolean })` (a 14px, or 10px if small, stroke SVG, aria-hidden) and path constants `I_LAYERS, I_SHOW, I_CHEVRON, I_DISCARD, I_PULL, I_PUSH, I_MOON, I_SUN`; `Count({ n, red? })` renders `<span className="sr"> · </span><span className="n">{n}</span>`.
- Shell markup: `<header class="topbar">{brand}<div class="tb-grp view">{layers}{show}{board only}</div><div class="tb-sp"/><div class="topbar-actions">{actions}</div></header>`.

- [ ] Step 1: Update LayersMenu.test to expect text `Layers` at 0 and accessible name `Layers · 1` with Metrics on. Run `npx vitest run src/shell/LayersMenu.test.tsx`: it fails.
- [ ] Step 2: LayersMenu button = `tb-b` + `on` when count, icon, "Layers", `Count` when count > 0, chevron. ShowMenu: `tb-b`, `show-n` and `schemas-n` become `.n` pills (`schemas-n` also `.red`), chevron icon instead of ▾. Shell: the markup above, Board only as `tb-b` with `on`.
- [ ] Step 3: CSS: `.tb-grp`, `.tb-b`, `.tb-b.on`, `.tb-b:disabled`, `.tb-b.pri`, `.n`, `.n.red`, `.sr` (visually hidden), `.tb-ico` (30px square), `.tb-grp.warn` with tokens. Remove the old `.pbtn.show-menu`, `.board-only`, `.topbar-actions .pbtn` rules they replace.
- [ ] Step 4: `npx vitest run src/shell`: passes. Commit `feat(acto): top bar view group and one button style`.

### Task 2: Changes group, conflicts group, theme icon (App, SaveButton, ChangesMenu)

**Files:** Modify `src/App.tsx:556-567`, `src/shell/SaveButton.tsx`, `src/shell/ChangesMenu.tsx`. Tests: `src/shell/SaveButton.test.tsx`, `src/App.test.tsx`.

**Interfaces:**
- Consumes: Task 1's `Icon`, `Count`, `.tb-*` classes.
- Produces: `SaveButton` gains `conflicts?: number` (disabled when > 0, title "Settle the conflicts first: Take stored or Keep mine"). New `ConflictGroup({ count, saving, onTake, onKeep })` in SaveButton.tsx renders null at 0, else `.tb-grp.warn` with "{count} changed elsewhere", **Take stored** and **Keep mine** (no counts). `TakeStoredButton`/`KeepMineButton` are removed.

- [ ] Step 1: SaveButton.test: `ConflictGroup` count 2 shows "2 changed elsewhere" and buttons named `Take stored` / `Keep mine`; `SaveButton` with `conflicts={1}` is disabled. App.test: names `Take stored`. Run: fails.
- [ ] Step 2: Implement. Push = icon + "Push" + `Count(unsaved)` ("Pushing…" while saving), `pri` when it can push. App: `actions` = `<ConflictGroup/>`, `<div class="tb-grp changes">` Discard · Pull · ChangesMenu(Push), then `<button class="tb-ico theme-toggle" aria-label={next} title={next}>` with moon/sun.
- [ ] Step 3: `npx vitest run`: all pass. `npx tsc -b` clean. Commit `feat(acto): changes and conflicts groups, theme icon; Push waits for conflicts`.

### Task 3: e2e, deploy, check live

**Files:** `e2e/regression/25-pull-live-and-topbar.spec.ts` (expectOneSize → per group: buttons 28px, one line, order View · [Conflicts] · Changes · theme; takeStored/keepMine names), `e2e/regression/19-pull-push-merge.spec.ts`, `e2e/regression/3-drafts.spec.ts` (names), `e2e/shell.spec.ts` (theme `toHaveAttribute('aria-label', …)`), `e2e/regression/30-metrics-live.spec.ts` + `src/board/metrics/EntranceChips.app.test.tsx` (Layers text), `e2e/showMenu.ts` if its selectors used the removed classes.

- [ ] Step 1: Update those tests to the new names and layout.
- [ ] Step 2: Build and deploy to dev (`docker build -f src/Acto/Dockerfile -t acto:local .`, import into `desktop-control-plane`, restart, port-forward 18083).
- [ ] Step 3: Run specs 25, 26, 30, shell headed against dev: pass. Screenshot light and dark and compare with the mock.
- [ ] Step 4: Commit `test(acto): top bar strip in the e2e suite`.
