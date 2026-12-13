# Acto: what the board shows (one Show ▾ menu for workflows and schemas)

Date: 2026-12-03. User: "need to add dropdown multi select for workflow components visibility, it will be over loaded when
it get to production. the schemas visibility also need to consistent with the approach". Then: "add the schemas to the
dropdown with its category", and the clarifications "ghosts not on dropdown · align the chat · pull operation update the
dropdown too · dropdown last state saved on localstorage". Approved 2026-12-03 against the mock
https://claude.ai/artifact/1uLphRvFEBS1ic7pztXC7i (version 3).

Replaces the **Schemas** toggle (2026-11-26, `shell/schemasMode.ts`, key `acto.schemas`).

## The menu

**Show ▾** and **Board only** sit in the **top bar above the canvas**, in `.topbar-actions` before Discard · Pull · Push, at exactly the top bar's button size (26px high, 12.5px, padding 0 12px, 6px gaps) [user, 2026-12-03: "locate the dropdown and board only above canvas, align it with the buttons"]. Nothing is overlaid on the board's top right any more. The menu drops down from its button, right-aligned to it.

- **Button.** It reads `Show`, with a triangle icon and a caret.
  - It always carries the red orphan count (as the toggle did, whether the Schemas mode is on or off).
  - While a workflow row is unticked it adds `shown/total` workflows (e.g. `4/6`).
  - While any schema is ticked it adds the shown schema count.
  - It is filled with the accent whenever the board differs from the default. The default is every workflow row ticked and
    no schema row ticked.
- **Menu.** A popover under the button. Click outside or Esc closes it, and Esc gives focus back to the button. It holds:
  - **One search box** at the top, "Find a workflow or schema". It filters both sections by name, case-insensitive.
  - **Workflows section.** Header `Workflows`, `shown of total`, **All · None**. Then the groups:
    - **Running**: workflows the live state says run.
    - **Stopped**: every other workflow.
    - **No workflow**: one row, "steps in no workflow", covering parked steps and orphan steps.
  - **Schemas section.** Header `Schemas`, `shown of total` (or `off`), **All · None**. Then the groups, by category
    (`design/schemaStates.ts`):
    - **Orphan**, with its red count.
    - **Held**.
    - **Wired**.
  - The section headers stay pinned while the list scrolls.
- **Rows.**
  - A workflow row is a checkbox, the workflow's hue triangle, its name, a green dot if running, and its step count.
  - A schema row is a checkbox, a schema swatch, `name version`, and where it is used: `I · normalizer`,
    `held by <processor>` or `no processor` (full text in the title).
  - Rows are A–Z inside a group (schemas: name, then version).
- **Group checkbox.** It is tri-state (checked, unchecked, indeterminate) and counts `ticked/total` for the group. Clicking
  it ticks or unticks **only the group's rows that match the search**. So with 50+ workflows, typing `ems` and ticking
  Stopped shows only the stopped `ems` workflows.
- **All · None** act on their whole section, ignoring the search.
- The footer reads: "A view only: the draft, Push and Pull still cover everything. Wired schemas show only while one of
  their steps is shown."

## What a tick shows

1. **Workflows.** An unticked workflow hides:
   - its triangle, its entry arrows and its cache lines;
   - every step that only hidden workflows use (a step shows while **any** shown workflow uses it);
   - every cache that only hidden workflows link;
   - every wire with a hidden end (a wire shows only when both of its ends are shown).

   Unticking **No workflow** hides the steps that belong to no workflow (parked and orphan steps).

1a. **Caches** [added 2026-12-13]. The menu has a **Caches** section between Workflows and Schemas, with one row per cache,
   sorted A-Z. Each row shows the workflows that list the cache, or `no workflow`. The section has All / None and a
   `n of m` count of ticks, and the search covers it. Ticks start on, and a cache's own tick **only hides**: a cache is drawn
   while its tick is on **and** rule 1 lets it be drawn. A cache that no workflow lists follows **No workflow**. A ticked row
   that rule 1 keeps off is greyed and reads `workflow hidden`. An unticked cache's ghost and ghost cache lines are hidden
   too. A jump to an unticked cache (rule 10) ticks it first, then shows its first listing workflow if that is still
   needed. While any cache is unticked, the Show button shows `−n`. `set_shown` has a `caches` section (ids or exact names,
   no groups), and `read_shown` returns cache rows (`where`, `shown`, `blocked`).
2. **Schemas.** Ticking any schema row turns the Schemas mode on, with today's rules unchanged: read-only cards, Delete only
   on orphans, held schemas wired to the dark card of the processor no step uses. No schema ticked is the mode off.
   - A ticked **wired** schema shows only while at least one step that uses it is shown.
   - A ticked **held** schema shows with its processor's dark card. The card shows while any schema it holds is shown.
   - A ticked **orphan** shows on its own tick alone.
3. **Ghosts are not in the menu.** A ghost (deleted in the draft) has no row.
   - A ghost step, wire or cache follows its workflow(s), by the same rules as a live one.
   - A ghost workflow and a ghost with no workflow are always shown.
   - A ghost schema (a deleted orphan) is shown whenever the Schemas mode is on.

   So nothing deleted can disappear from view while it waits for Push.
4. **The board chip** reads `board · 4 of 6 workflows shown` while any workflow row is unticked (`board · 6 workflows`
   otherwise).

## Pull and the live state update the menu

5. **Pull** (button or chat):
   - New workflows and schemas get rows, and removed ones lose their rows and their saved ticks.
   - A schema whose category changed moves to its new group: wired → orphan when its last step's processor stops using
     it, orphan → wired, held ↔ wired.
   - Edits on the board (a new step, a deleted workflow, a processor slot change) update the menu the same way, at once.
6. **Running / Stopped** follow the live store (`live/liveClient.ts`): the hub between Pulls, and the actual read on every
   Pull. A workflow moves group when its state changes. Its tick does not change.
7. **What new rows start as.**
   - A workflow arriving by Pull, or made on the board (new triangle, paste, chat), starts **shown**.
   - A schema arriving by Pull starts ticked only if its whole group was ticked just before. Otherwise it starts unticked,
     as every schema starts off today.

## Saved per browser

8. **localStorage** keeps the menu's last state, under one key `acto.shown`:
   `{ "hiddenWorkflows": [ids, "no-workflow"?], "shownSchemas": [ids], "schemaGroupsAll": ["orphan"?, "held"?, "wired"?], "hiddenCaches": [ids] }`.
   - Caches store the **hidden** ids, as workflows do. A stored state without `hiddenCaches` reads as every cache ticked.
   - Workflows store the **hidden** ids, so a workflow that arrives later is shown (rule 7).
   - Schemas store the **shown** ids, so a schema that arrives later is off unless its whole group was ticked (rule 7).
   - Ids that no longer exist are dropped on load and after every Pull.
   - The search text and the menu's open/closed state are not kept.
   - A storage that refuses or holds junk is ignored: the default state.
   - **Migration:** if `acto.shown` is absent and the old `acto.schemas` is `'1'`, every schema starts ticked. Then
     `acto.schemas` is removed.
9. **View only.**
   - Nothing about what is shown is sent to BaseAPI or shared with other designers or other tabs.
   - Push, Pull, Discard, Take stored / Keep mine, the dry run, the problem lines and Output all cover every row, shown
     or not.
   - Undo/redo do not record what is shown.
   - Fit and the minimap use only what is shown.
   - Box select and Ctrl+click reach only what is shown.
   - A pick on something that becomes hidden is dropped (as turning the Schemas toggle off dropped schema picks).
10. **Jumping to a hidden item** brings it back. This covers an Inspector chip, an Output or problem line, Ask chat, and
    the chat's `pick`. The item's workflow is re-ticked, or for a step in several workflows the first one A–Z; for a step
    in none, No workflow. A schema's own row is ticked. The menu and storage update, and the board pans to the item as
    today.

## The chat is aligned

11. `set_schemas_mode` is **removed** and replaced by **`set_shown`**, which changes ticks exactly as the menu does.

    ```
    set_shown({
      workflows?: { show?: string[], hide?: string[], all?: boolean, none?: boolean },
      schemas?:   { show?: string[], hide?: string[], all?: boolean, none?: boolean }
    })
    ```

    - Entries in `show`/`hide` are ids, names, or the group names `running`, `stopped`, `no-workflow` (workflows) or
      `orphan`, `held`, `wired` (schemas).
    - `all`/`none` apply first, then `show`, then `hide`.
    - Unknown entries are reported, and nothing changes when every entry is unknown.
    - It is saved like a menu change. The reply says what is now shown, e.g. "4 of 6 workflows shown · schemas: 3 orphans".
    - It is not a board change, so undo does not reverse it.
12. A new **`read_shown`** returns the menu's state: every workflow and schema row with its group and `shown`, the counts,
    and whether the Schemas mode is on.
13. `read_board` and the `list_*` tools still see **everything**. Each workflow, step, cache and schema is marked
    `shown: true|false`.
14. A chat tool that **acts on** a hidden item shows it first, by rule 10, and says so in its reply ("showed ems-export to
    act on transcoder"). This covers pick, connect, move, bend, copy, delete, link cache and restore ghosts. A tool that
    only reads does not change what is shown.
15. The card tools' "Schemas mode is off" failure (`chat/tools/cards.ts` `MODE_OFF`) now names `set_shown`.

## Not added

- No "Show only these" on the selection bar, no keyboard shortcut, and no per-workflow eye on the triangle. The menu and
  `set_shown` are the only ways to change what is shown (one trigger per action).
- No sharing of what is shown through BaseAPI, and no server-side filter (every row is still loaded).

## Code map (where it lands)

- `shell/schemasMode.ts` → `shell/shown.ts`: the stored state, read/write, migration, and dropping missing ids.
- `shell/Shell.tsx`: the `schemas` prop becomes `show` (button + menu). A new `shell/ShowMenu.tsx` holds the menu.
- `App.tsx`: the `schemasRef` and `toggleSchemas` pair becomes a shown state. The commands `schemasMode`/`setSchemasMode`
  become `shown()`/`setShown()`, plus `reveal(id)` for rule 10.
- `board/toFlow.ts` (or a new `board/visible.ts`): a pure `visibleOf(board, ghosts, shown) → Set<id>` used by the
  nodes, edges, Fit, the minimap and box select.
- `chat/tools/design.ts`: `set_shown`. `chat/tools/read.ts`: `read_shown`, and `shown` on the list/read tools.
  `chat/tools/cards.ts`: the MODE_OFF text.

## Tests

- **Unit:**
  - `visibleOf`: shared step, wire ends, caches, No workflow, ghosts, wired/held/orphan schemas.
  - `shown.ts`: missing ids dropped, junk ignored, migration from `acto.schemas`, new rows per rule 7.
  - Menu: group tri-state, search-scoped group ticks, All/None, button chips and fill.
  - Chat `set_shown`/`read_shown`, and the reveal-on-act tools.
- **Regression e2e** (new spec 26, headed):
  - tick and untick in the real menu on the real stack, and check the board;
  - a reload keeps the ticks;
  - Pull adds and removes rows;
  - an e2e workflow starting moves to Running;
  - ghosts stay shown;
  - Push still sends a change in a hidden workflow;
  - the chat's `set_shown` matches the menu.
- **Existing specs:** regression 13 (schemas mode) and the Shell tests move from the toggle to the menu.
