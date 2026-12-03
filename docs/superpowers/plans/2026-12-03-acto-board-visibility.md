# Acto Board Visibility (Show ▾) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the board's Schemas toggle with one **Show ▾** multi-select menu (Workflows: Running / Stopped / No workflow; Schemas: Orphan / Held / Wired). It decides what the board draws, is saved per browser, follows Pull, and is matched by the chat's `set_shown` / `read_shown`.

**Architecture:**
- **State and storage.** A pure `Shown` value (hidden workflow ids, shown schema ids, the schema groups fully ticked) lives in `shell/shown.ts`, with storage, migration and `reconcile` (prune missing ids, tick arrivals).
- **What is drawn.** A pure `visibleOf(board, ghosts, shown)` in `board/visible.ts` gives the sets of shown items. `toFlow` draws only those, so Fit, the minimap and box select (which all read the flow nodes) follow with no change of their own.
- **Wiring.** `App.tsx` holds the state, reconciles it on every board change, drops hidden picks, and reveals hidden items when something jumps to them. `ShowMenu.tsx` is the UI. The chat gets `set_shown` / `read_shown` through `ActoCommands`.

**Tech Stack:** React 19, React Flow 12, TypeScript, vitest + Testing Library, Playwright (headed regression suite).

**Spec:** `docs/superpowers/specs/2026-12-03-acto-board-visibility-design.md` (approved mock: https://claude.ai/artifact/1uLphRvFEBS1ic7pztXC7i v3)

## Global Constraints

- **Storage.** One key, `acto.shown`, holding `{ "hiddenWorkflows": [...], "shownSchemas": [...], "schemaGroupsAll": [...] }`.
  - The No workflow row's id is the literal `"no-workflow"`.
  - Migration: no `acto.shown` and `acto.schemas === '1'` → every schema ticked; then `acto.schemas` is removed.
  - A storage that throws or holds junk gives the default state. Search text and open/closed are not stored.
- **Default state.** Every workflow row ticked, no schema row ticked. The button is filled (`.on`) whenever the state differs from it.
- **Placement (user, 2026-12-03).** Show ▾ and Board only sit in the top bar `.topbar-actions`, before Discard, with top-bar sizing (26px, 12.5px, padding 0 12px, 6px gaps); nothing overlays the board.
- **Button.**
  - Text `Show`, placed before Board only, with the red orphan count always shown.
  - `shown/total` workflows when any workflow row is unticked; the shown-schema count when any schema is ticked.
  - Title "Choose what the board shows".
- **Menu copy (exact):**
  - Search placeholder: "Find a workflow or schema".
  - Section heads: `Workflows`, `Schemas`; each head shows `shown of total`, or `off` when no schema is ticked.
  - Group heads: `Running`, `Stopped`, `No workflow`, `Orphan`, `Held`, `Wired`.
  - No workflow row: "steps in no workflow".
  - Footer: "A view only: the draft, Push and Pull still cover everything. Wired schemas show only while one of their steps is shown."
- **Board chip:** `board · N of M workflows shown` while any workflow row is unticked.
- **View only.** Nothing is sent to BaseAPI. Undo/redo never record it. Push, Pull, Discard, the dry run and Output cover hidden rows.
- **Obstacles.** Hidden blocks stay obstacles for drop and push-aside (`occupied` unchanged). Ticking a workflow back can never reveal an overlap. *(Decision: the spec is silent here.)*
- **Membership.** A workflow's steps = `reachOf(b, wf)` (design/board.ts). Its caches = `cacheIds`. A step in no workflow belongs to the `no-workflow` row.
- **Hues.** A workflow row's triangle uses the hue it has on the board: `hueOf` when the workflow is selected, otherwise the plain triangle colour the board uses for unselected triangles.
- **Chat.** `set_schemas_mode` is removed (not kept as an alias).

## Review Focus

1. **A step shared by a shown and a hidden workflow, and a wire between a shown step and a hidden step.** The shared step shows and that wire does not. → Task 2 test `shared step stays, wire to a hidden end goes`.
2. **A Pull that deletes the only workflow a picked step belonged to.** The pick is dropped by the existing trim, and the deleted workflow's id leaves `hiddenWorkflows`. → Task 5 test `a pull that removes a hidden workflow drops its id`.
3. **A ghost whose workflow is hidden, then the workflow is deleted (ghosted) too.** A ghost workflow is always shown, so the ghost step shows again. → Task 2 test `a ghost workflow is always shown, and so are ghosts of its steps`.
4. **Search narrows a group, then the group's checkbox is clicked.** Only the matching rows change, and the tri-state reflects the whole group. → Task 4 test `group tick acts on the search's rows only`.
5. **The chat acts on a hidden step (connect).** The step's workflow is re-ticked, and the reply says `showed <workflow>`. → Task 6 test `connect on a hidden step shows its workflow and says so`.

---

### Task 1: `Shown` state, storage, reconcile

**Files:**
- Create: `src/Acto/src/shell/shown.ts`
- Create: `src/Acto/src/shell/shown.test.ts`
- Delete: `src/Acto/src/shell/schemasMode.ts`, `src/Acto/src/shell/schemasMode.test.ts` (in Task 5, when App stops importing them)

**Interfaces:**
- Consumes: `BoardState` (design/board.ts), `schemaStates`, `SchemaState` (design/schemaStates.ts), `reachOf`.
- Produces:
  - `NO_WORKFLOW = 'no-workflow'`
  - `interface Shown { hiddenWorkflows: string[]; shownSchemas: Id[]; schemaGroupsAll: SchemaState[] }`
  - `DEFAULT_SHOWN: Shown`
  - `readShown(storage: Storage | null): Shown`
  - `writeShown(storage: Storage | null, s: Shown): void`
  - `isDefault(s: Shown): boolean`
  - `setWorkflows(s: Shown, ids: readonly string[], show: boolean): Shown`
  - `setSchemas(s: Shown, ids: readonly Id[], show: boolean): Shown` (both pure, both keep order and dedupe)
  - `reconcile(s: Shown, b: BoardState, prevSchemaIds: ReadonlySet<Id> | null): Shown`. Returns the **same object** when nothing changes. It:
    1. drops workflow ids not in `b.workflows` (keeping `no-workflow`) and schema ids not in `b.schemas`;
    2. ticks every unticked schema that is new (not in `prevSchemaIds`; with `null`, every unticked schema) and whose current group is in `schemaGroupsAll`;
    3. recomputes `schemaGroupsAll` as the groups with ≥1 schema, all ticked.

- [ ] **Step 1: Write the failing tests** in `shown.test.ts`:
  - `reads the default when nothing is stored, junk is stored, or storage throws` → `DEFAULT_SHOWN` each time.
  - `migrates acto.schemas=1 to every schema ticked and removes the old key`: `readShown` returns `schemaGroupsAll: ['orphan','held','wired']` and empty `shownSchemas`; the next `reconcile(s, b, null)` ticks all; `storage.getItem('acto.schemas')` is `null`.
  - `round-trips through acto.shown`.
  - `reconcile drops ids that are gone, keeps no-workflow`.
  - `a schema arriving in a fully ticked group is ticked; in a partly ticked group it is not`, using `prevSchemaIds = new Set([...old])`.
  - `a schema that moves into a fully ticked group keeps its tick` (it is in `prevSchemaIds`, so it stays unticked).
  - `reconcile returns the same object when nothing changes` (`toBe`).
  - `isDefault`: true for `DEFAULT_SHOWN`, false after `setWorkflows(s, ['w1'], false)` or `setSchemas(s, ['s1'], true)`.

- [ ] **Step 2: Run them to see them fail**
  Run: `cd src/Acto && npx vitest run src/shell/shown.test.ts`. Expected: FAIL (module not found).

- [ ] **Step 3: Implement `shell/shown.ts`** to the interfaces above. `readShown` validates the shape: each field must be an array of strings, and `schemaGroupsAll` entries must be one of the three states; anything else gives the default.

- [ ] **Step 4: Run the tests to see them pass**
  Run: `npx vitest run src/shell/shown.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit**
  `git add src/Acto/src/shell/shown.ts src/Acto/src/shell/shown.test.ts && git commit -m "feat(acto): the Show state, stored per browser"`

### Task 2: `visibleOf` and the menu's rows

**Files:**
- Create: `src/Acto/src/board/visible.ts`, `src/Acto/src/board/visible.test.ts`

**Interfaces:**
- Consumes: `Shown`, `NO_WORKFLOW` (Task 1); `GhostItem` (design/ghosts.ts); `schemaStates`, `schemaRefs`, `steplessProcessors`, `heldBy`.
- Produces:
  - ```ts
    interface Visible {
      workflows: ReadonlySet<Id>; steps: ReadonlySet<Id>; caches: ReadonlySet<Id>;
      schemas: ReadonlySet<Id>; processors: ReadonlySet<Id>; schemasOn: boolean;
      ghost(g: GhostItem): boolean
    }
    ```
  - `visibleOf(b: BoardState, ghosts: readonly GhostItem[], s: Shown): Visible`
  - `workflowsOfStep(b: BoardState): Map<Id, Id[]>`
  - `menuRows(b, s, running: (wf: Id) => boolean): { workflows: WorkflowRowView[]; schemas: SchemaRowView[] }`, where:
    - `WorkflowRowView = { id: string; name: string; group: 'running' | 'stopped' | 'none'; steps: number; shown: boolean }`
    - `SchemaRowView = { id: Id; name: string; version: string; group: SchemaState; where: string; shown: boolean }`
    - `where` is `'I · normalizer, O · x'` for wired (slot letters from `SLOT_LETTER`), `'held by <processor name>'` for held, `'no processor'` for orphan.
    - Rows are sorted A–Z inside each group (schemas by name, then version).

**Rules** (spec rules 1–3):
- **Steps and wires.** A step is shown iff some shown workflow reaches it, or it is in none and `no-workflow` is not hidden. A wire is shown iff both of its ends are.
- **Caches.** A cache is shown iff a shown workflow lists it. A cache no workflow lists follows `no-workflow`.
- **Schemas.** `schemasOn` = `shownSchemas.length > 0`.
  - wired: shown iff ticked and a shown step uses it;
  - held: shown iff ticked (its processor card shows iff any schema it holds is shown);
  - orphan: shown iff ticked.
- **Ghosts.**
  - Workflow ghost → true.
  - Step ghost → true if `assignments` is empty or absent, else any of its `workflowIds` is shown or is a ghost workflow.
  - Cache ghost → true unless every live workflow listing it is hidden.
  - Schema ghost → `schemasOn`.
  - Wire, entry and cacheLink ghosts → both ends shown (a live end by the sets; a ghost end by this same rule). An entry or cacheLink end that is a workflow counts as shown when it is shown or ghosted.

- [ ] **Step 1: Write the failing tests** in `visible.test.ts`, on a small `BoardState` fixture (reuse the builders in `board/testApi.ts` or `design/*.test.ts`):
  - `all shown by default; no schemas`
  - `shared step stays, wire to a hidden end goes` (w1: a→b; w2: b→c; hide w2 → `steps` = {a, b}; wire b→c not shown since c is hidden)
  - `no-workflow hides parked and orphan steps`
  - `cache follows the workflows that link it`
  - `wired schema shows only with a shown step; held shows with its processor card; orphan on its own tick`
  - `a ghost workflow is always shown, and so are ghosts of its steps`
  - `a schema ghost shows only while schemasOn`
  - `menuRows groups, sorts and describes` (assert `where` strings exactly)

- [ ] **Step 2: Run them to see them fail**
  `npx vitest run src/board/visible.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement `board/visible.ts`.**

- [ ] **Step 4: Run them to see them pass.** Expected: PASS.

- [ ] **Step 5: Commit** `feat(acto): what the board shows, from the Show state`

### Task 3: `toFlow` draws only what is visible

**Files:**
- Modify: `src/Acto/src/board/toFlow.ts` (`BoardView` at :17-35, `toFlow` at :103 onward, the ghost filter at :246-252)
- Modify: `src/Acto/src/board/toFlow.test.ts`

**Interfaces:**
- Consumes: `Visible` (Task 2).
- Produces:
  - `BoardView.visible?: Visible` **replaces** `BoardView.schemas?: boolean`.
  - With `visible` absent, everything is drawn and the Schemas mode is off. That is today's default, so existing tests keep passing.

- [ ] **Step 1: Write the failing tests** in `toFlow.test.ts`:
  - `hidden workflow: no triangle, entry or cache-line edges`
  - `hidden step: no node; wires touching it dropped`
  - `schemas drawn only when visible.schemasOn, and only the visible ones`
  - `ghosts filtered by visible.ghost`

  Replace each existing `schemas: true` in this file with `visible: visibleOf(b, [], { ...DEFAULT_SHOWN, shownSchemas: Object.keys(b.schemas) })`.
- [ ] **Step 2: Run them to see them fail.** `npx vitest run src/board/toFlow.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Replace `schemasOn = view.schemas === true` with `view.visible?.schemasOn ?? false`.
  - Skip any workflow, step, cache, schema or processor node not in its set.
  - Skip any edge with an end that has no node.
  - Filter ghosts with `view.visible?.ghost(g) ?? true`, keeping the existing `b.schemas[g.row.id]` check.
- [ ] **Step 4: Run** `npx vitest run src/board`. Expected: PASS (Board, minimap and box select tests unchanged).
- [ ] **Step 5: Commit** `feat(acto): the board draws only what Show leaves visible`

### Task 4: The Show ▾ menu in the shell

**Files:**
- Create: `src/Acto/src/shell/ShowMenu.tsx`, `src/Acto/src/shell/ShowMenu.test.tsx`
- Modify: `src/Acto/src/shell/Shell.tsx:15-16,131-145` (the `schemas` prop becomes `show`)
- Modify: `src/Acto/src/shell/shell.css:43-48`
- Modify: `src/Acto/src/shell/Shell.test.tsx:87-105` (the Schemas-button test becomes a Show-button test)

**Interfaces:**
- Consumes: `menuRows` output (Task 2), `Shown`, `setWorkflows`, `setSchemas`, `isDefault` (Task 1).
- Produces:
  - `ShowMenu(props: { rows: ReturnType<typeof menuRows>; orphans: number; isDefault: boolean; onWorkflows(ids: string[], show: boolean): void; onSchemas(ids: Id[], show: boolean): void })`
  - Shell prop `show?: ShowMenuProps`, rendered before Board only in `.board-btns`.

- [ ] **Step 1: Write the failing tests** in `ShowMenu.test.tsx`:
  - `button: Show, red orphan count always, 4/6 when a workflow is hidden, schema count when ticked, .on unless default`
  - `opens on click; Esc closes and refocuses the button; click outside closes`
  - `rows grouped Running / Stopped / No workflow and Orphan / Held / Wired with the exact copy` (see Global Constraints)
  - `group tick acts on the search's rows only` (search "ems", click Stopped → `onWorkflows(['em1','em2'], …)` only); the group checkbox `indeterminate` when partly ticked
  - `All / None per section call back with every id of that section, ignoring the search`
  - `search filters both sections, case-insensitive; an empty section says "No workflow matches." / "No schema matches."`

  In `Shell.test.tsx`: `the Show button sits before Board only`.
- [ ] **Step 2: Run them to see them fail.** `npx vitest run src/shell`. Expected: FAIL.
- [ ] **Step 3: Implement `ShowMenu.tsx`** and the Shell change.
  - **CSS:** the menu is 340px wide, its list `max-height: 440px; overflow: auto`, and the section heads are `position: sticky; top: 0`.
  - **Button:** `.pbtn.show-menu` reuses today's `.schemas-toggle` look (icon + `.schemas-n` red count, `.on` fill). Remove `.schemas-toggle`.
  - **Rows:** checkboxes are real `<input type="checkbox">` inside `<label>`, and the menu has `role="dialog" aria-label="What the board shows"`.
- [ ] **Step 4: Run** `npx vitest run src/shell`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(acto): the Show menu replaces the Schemas toggle`

### Task 5: App wiring: state, Pull, picks, reveal, chip

**Files:**
- Modify: `src/Acto/src/App.tsx` (:49 import, :131-134 state, :189-211 toggle/settle, :269/:283/:362 `schemasRef` uses, :375-384 view, :396-401 commands, :421 Shell prop)
- Modify: `src/Acto/src/shell/Shell.tsx` + `shell.css`: a **new** chip `.board-chip`, top-left of the board pane (Acto has no board chip today). The mock styles it: mono 11px, card background, pill. Its text comes from a Shell prop `chip: string`.
- Delete: `src/Acto/src/shell/schemasMode.ts`, `schemasMode.test.ts`
- Test: `src/Acto/src/App.test.tsx`

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces, for Task 6 (`ActoCommands`, chat/toolTypes.ts), replacing `schemasMode` / `setSchemasMode`:
  - `shown(): Shown`
  - `setShown(next: Shown): void`. This saves the state, drops hidden picks, and places cards when the Schemas mode turns on, as `toggleSchemas` does today with `settledPlaces`.
  - `takeRevealed(): string[]`: the names revealed since the last call, then cleared.
- `schemasRef.current` stays as a derived ref (`shownSchemas.length > 0`) for the existing key and drag handlers at :269, :283, :362.

**Behaviour:**
- **State.** `const [shown, setShownState] = useState(() => readShown(storage))`. Every change goes through one `applyShown(next)`, which writes storage, updates the ref, drops picks the new `visibleOf` hides (`withPicks`), and runs `settledPlaces` when `schemasOn` goes false → true.
- **Reconcile** on every board-state change, with a `useRef` of the previous schema id set (`null` before the first load): `reconcile(shown, state, prevIds)`. If the result differs, call `applyShown`. This covers Pull, Discard, edits and load (spec rules 5, 7, 8).
- **Groups.** Running / Stopped come from `statusOf(liveState, wf) === 'running'` in `menuRows`.
- **Reveal** (spec rule 10). `setSelection` (and `boardCenter` / `boardFocus` callers) first reveals every picked or focused item that `visibleOf` hides:
  - a step → its first shown-able workflow A–Z (`workflowsOfStep`), or `no-workflow`;
  - a cache → the first workflow A–Z listing it;
  - a schema → its own id;
  - a workflow → itself.

  Each revealed name is pushed to the list `takeRevealed()` returns.
- **Top bar (user, 2026-12-03).** Show ▾ and Board only move into `.topbar-actions` (App.tsx header), before Discard, sized by `.topbar-actions .pbtn`. Shell stops rendering `.board-btns`; Board only's state stays Shell's (panelLayout), so Shell exports a `BoardOnlyButton`-style piece or takes a render prop — the implementer picks the smallest change that keeps Shell owning the layout state. Regression 25's top-bar test must include both new buttons (same size, same line, 6px gaps, flush right).
- **Chip.** The new board chip reads `board · ${total} workflows`, or `board · ${shown} of ${total} workflows shown` while any workflow row is unticked (spec rule 4).

- [ ] **Step 1: Write the failing tests** (App-level, with `testApi`):
  - `menu hides a workflow; reload keeps it` (re-render with the same `storage`)
  - `a pull that removes a hidden workflow drops its id` (`acto.shown` no longer lists it)
  - `a new workflow from Pull is shown; a new orphan from Pull is ticked only if Orphan was all ticked`
  - `hiding drops picks on hidden items`
  - `an Inspector chip on a hidden step shows its workflow`
  - `turning schemas on places unplaced cards` (moved from the old toggle test)
  - `board chip says 4 of 6 workflows shown`
- [ ] **Step 2: Run them to see them fail.** `npx vitest run src/App`. Expected: FAIL.
- [ ] **Step 3: Implement** the behaviour above and delete `schemasMode.ts` and its test.
- [ ] **Step 4: Run** `npx vitest run && npx tsc -b`. Expected: PASS, 0 type errors.
- [ ] **Step 5: Commit** `feat(acto): Show is saved, follows Pull, reveals what a jump needs`

### Task 6: The chat is aligned

**Files:**
- Modify: `src/Acto/src/chat/toolTypes.ts:19-22` (commands per Task 5)
- Modify: `src/Acto/src/chat/tools/design.ts:480-495` (remove `set_schemas_mode`, add `set_shown`)
- Modify: `src/Acto/src/chat/tools/read.ts` (`read_shown`, plus `shown` on `list_workflows`, `list_schemas`, `read_board`)
- Modify: `src/Acto/src/chat/tools/cards.ts:13-16,51` (`MODE_OFF` names `set_shown`; `schemasMode` derived from `shown()`)
- Modify: `src/Acto/src/chat/runTool.ts` (append revealed names)
- Modify: `src/Acto/src/chat/prompt.ts:53` (the Schemas paragraph names Show ▾, `set_shown`, `read_shown`)
- Modify: `src/Acto/src/chat/tools/testContext.ts` (fake `shown` / `setShown` / `takeRevealed`)
- Test: `src/Acto/src/chat/tools/boardTools.test.ts`, `runTool.test.ts`, `prompt.test.ts`, `ChatHost.test.tsx`, `useChat.test.tsx` (replace `setSchemasMode` / `schemasMode` uses)

**Interfaces:**
- Consumes: `ActoCommands.shown/setShown/takeRevealed` (Task 5); `setWorkflows`, `setSchemas` (Task 1); `menuRows` (Task 2).
- Produces the tool `set_shown` with parameters:

  ```json
  { "workflows": { "show": [string], "hide": [string], "all": boolean, "none": boolean },
    "schemas":   { "show": [string], "hide": [string], "all": boolean, "none": boolean } }
  ```

  - Both sections are optional, and so is every field inside them.
  - An entry is an id, an exact name (case-insensitive), or a group name: `running`, `stopped`, `no-workflow` / `orphan`, `held`, `wired`.
  - Order: `all`, then `none`, then `show`, then `hide`.
  - Unknown entries are listed in the result. If every entry is unknown, nothing changes and `ok: false`.
  - Result text: `"<n> of <m> workflows shown · schemas: <k> shown"` (or `schemas: off`). The action text is `show`.

  `read_shown` returns `{ workflows: WorkflowRowView[], schemas: SchemaRowView[], schemasMode: 'on'|'off' }`.
- **Reveal.** `runTool` calls `ctx.commands.takeRevealed()` after a `done` outcome. If the list is non-empty, it appends ` · showed <names, comma-joined> to act on them` to both `result` and `action`.

- [ ] **Step 1: Write the failing tests:**
  - `set_shown hides by group and shows by name`
  - `set_shown with only unknown entries changes nothing and fails`
  - `set_shown order: all then none then show then hide`
  - `read_shown lists rows with groups and shown`
  - `list_workflows and read_board mark shown`
  - `connect on a hidden step shows its workflow and says so` (fake `takeRevealed` returns `['ems-export']`, result ends `· showed ems-export to act on them`)
  - `the Schemas-off failure names set_shown`
  - `the prompt names set_shown and read_shown, not set_schemas_mode`
- [ ] **Step 2: Run them to see them fail.** `npx vitest run src/chat`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npx vitest run && npx tsc -b`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(acto): the chat shows and hides as the Show menu does`

### Task 7: Headed regression and existing e2e

**Files:**
- Create: `src/Acto/e2e/regression/26-show-menu.spec.ts`
- Modify: `src/Acto/e2e/regression/13-schemas.spec.ts:42,152`, `14-schemas-live.spec.ts:40`, `src/Acto/e2e/chat-schemas.spec.ts:33` (the `toggle` helper becomes `showSchemas(page, on: boolean)`, which opens Show ▾ and clicks Schemas All or None)
- Modify: `src/Acto/e2e/regression/README.md` (a section for spec 26 and the helper change)

**Interfaces:**
- Consumes: the e2e guard (`e2e/fixtures.ts`, only `e2e-` rows written) and the fake hub `staleHub` from `25-pull-live-and-topbar.spec.ts`. Move it to `e2e/regression/fakeHub.ts` and import it from both specs.

**Spec 26 tests** (headed; seed e2e- workflows w1, w2 sharing a step, plus an e2e orphan schema):
1. `hide w2 in the menu: its triangle and only-its steps leave the board; the shared step and w1 stay; chip says shown`
2. `reload keeps the ticks (acto.shown)`
3. `Pull: a workflow seeded through the API meanwhile arrives shown; one deleted meanwhile loses its row`
4. `fake hub reports w1 running → w1 moves to Running in the menu, tick unchanged`
5. `a ghost of a step in a hidden workflow follows it; deleting w2 (ghost workflow) shows it`
6. `Push sends a change made in w2 before it was hidden` (assert via GET on the API)
7. `Schemas: Orphan group shows the e2e orphan card; None hides it; the red count stays`
8. `an Inspector chip on a hidden step shows its workflow`

The chat's `set_shown` is not tested here: the real-model spec costs tokens. Its unit tests cover it.

- [ ] **Step 1: Write spec 26** and move `staleHub` to `fakeHub.ts`.
- [ ] **Step 2: Update specs 13, 14 and chat-schemas** to the `showSchemas` helper. Spec 13's `btns.nth(0)` class check becomes `/\bshow-menu\b/`.
- [ ] **Step 3: Run it headed.**
  `cd src/Acto && npx playwright test e2e/regression/26-show-menu.spec.ts e2e/regression/13-schemas.spec.ts --headed`. Expected: all pass, and the teardown line says `e2e- rows left: 0; real rows changed beyond location: 0`.
- [ ] **Step 4: Run the full suite headed.**
  `npx playwright test --headed`. Expected: no new failures (last baseline: 191 passed, 56 skipped).
- [ ] **Step 5: Commit** `test(acto): regression 26 for the Show menu; schemas specs use it`

### Task 8: Ship to dev

- [ ] **Step 1:** `cd src/Acto && npx vitest run && npx tsc -b && npm run build`. Expected: all pass.
- [ ] **Step 2: Deploy** (memory: the node is kind `desktop-control-plane`):
  - `docker build -f src/Acto/Dockerfile -t acto:local .`
  - `docker save --platform linux/amd64 acto:local | docker exec -i desktop-control-plane ctr -n k8s.io images import -`
  - `kubectl -n skp rollout restart deploy/acto`
  - Restart the port-forward `kubectl -n skp port-forward svc/acto 18083:8080`.
  - Expected: the served `index-*.js` hash changes.
- [ ] **Step 3:** Open http://localhost:18083. Check that Show ▾ is there and that a browser which had the old Schemas toggle on opens with every schema ticked (migration).
- [ ] **Step 4:** Commit only if something changed. Push only when the user asks.
