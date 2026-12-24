# Acto: connection points on every side, the workflow as a circle

Date: 2026-12-24 · Status: approved mock, design for review
Mock (approved 2026-12-24): https://claude.ai/artifact/E6FR1zM1agooVRLZ5pAaLQ

## Intent

The user wants to design workflows with no orientation limits: a chain may run right, down, left or up. Rotate (built
2026-12-23, bddeecf6 + 76a17aed) did that by turning whole cards a quarter turn, and the user does not like it: "all the
approach of rotate it doesn't likable." It is replaced by connection points:

- A **step card** and a **cache card** get one connection point in the middle of each side, four in all [user picked
  one per side over four per side].
- The **workflow** becomes a **circle** with points all around it.
- A line leaves from whichever point the designer starts on and enters whichever point they drop on. The **arrowhead**
  is what shows the direction of flow [user: "for step what the most important the arrow head to specify the flow
  direction"].
- **Hover and select look the same on every kind of line**: wires, entry arrows, cache lines, and the ghosts of each
  [user, 2026-12-24, on approving the mock].

This is step 1. **Step 2**, moving a line's end from one point to another without deleting the line, is a separate
design with its own mock, after step 1 is built.

## Goals

1. Steps and caches have four points (right, bottom, left, top); the workflow circle has twelve.
2. Any point can start or end a line. The line runs from the point the drag started on to the point it was dropped on.
3. The chosen points are saved in BaseAPI with the board, and they come back on reload, pull and merge.
4. Lines that were never given points draw exactly where today's lines attach, so the existing board does not move.
5. Rotate is removed everywhere: Acto, the chat, the Kibana picture, BaseAPI (its columns dropped).
6. One hover and one selected look for every line kind, ghosts included.

## Non-goals

- Step 2 (drag an end to another point). Not in this build.
- Automatic choice of the nearest side ("floating edges"). The designer chooses; the board never re-picks a point when
  a card moves.
- Auto-routing around cards. Rejected before (see acto-wire-bend): a wire may pass behind its own blocks.
- More than one point per side.

## Anti-goals (a failure even if it works)

- An arrowhead that turns with the curve. The user rejected that on 2026-11-29. The head points straight into the side
  it lands on: right, down, left or up for a card; along the radius for the circle.
- Any existing line moving or changing its look when this ships, other than the agreed new curve and the spread of
  lines sharing a side (see Geometry and the cards).
- A new Acto rule beyond the database [user rule, 2026-11-18: "no redundant rule"]. Which kinds may connect stays as
  today.

## Constraints

- **Keep the current pattern** for layout storage [user, 2026-11-29]: layout lives on the domain rows, like BoardX/BoardY
  and the bends. No separate layout table.
- Layout changes count as layout in the change list and merge ("mine"), like bends and the old rotation.
- One trigger per action, no key hints [Acto simplicity rules].
- Removing Rotate from BaseAPI happens only after the mock is approved [user]. It is approved.
- Dev only. Prod gets it whenever the user next rolls Acto + BaseAPI out there.

## Approaches considered

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| A | **Two point columns on each line's own row** (wire, entry, cache link). Null = today's side. | Follows the bends pattern exactly; no data migration for existing lines. | **Picked** (user: "go ahead") |
| B | Floating edges: the board picks the nearest side each time it draws. | Nothing to store, but the designer cannot choose, and step 2 becomes pointless. | Dropped |
| C | A separate layout table keyed by line. | Clean separation, but against the user's "keep the current pattern". | Dropped |

## Design

### Points and how they are numbered

- A **card side** is a number, clockwise from the right, matching `turn.ts`'s CLOCKWISE order today:
  `0 = right, 1 = bottom, 2 = left, 3 = top`.
- A **circle point** is a number `0..11`, clockwise from 3 o'clock (`0` = right, `3` = bottom, `6` = left, `9` = top),
  30° apart.
- **Null means the classic point** of that end:

  | Line | Leaves from (null) | Enters by (null) |
  |---|---|---|
  | wire (step → step) | step side 0 (right) | step side 2 (left) |
  | entry arrow (workflow → step) | circle point 0 (the old tip) | step side 2 (left) |
  | cache line (workflow → cache) | circle point 6 (the old back) | cache side 3 (top) |

  So every line saved before this ships keeps attaching where it does today.

### BaseAPI

- Columns, `smallint NULL`, one pair per line row:
  - `step_next_steps.from_point`, `step_next_steps.to_point`
  - `workflow_entry_steps.from_point`, `workflow_entry_steps.to_point`
  - `workflow_caches.from_point`, `workflow_caches.to_point`
- DTOs, next to the bend lists, with **exactly the bend rules** (WireBends/CacheBends/EntryBends):
  - Step: `WirePoints: [{ nextStepId, from, to }]`
  - Workflow: `EntryPoints: [{ stepId, from, to }]`, `CachePoints: [{ cacheId, from, to }]`
  - Null list on a write keeps what is stored; a list is the whole set; an item for a line the row does not have is
    dropped, not refused; each line at most once.
  - `from`/`to` are each nullable. Validation: a card side must be 0–3; a circle point 0–11 (the circle end is the
    workflow's end of an entry arrow or cache line). Out of range is refused (400), like a non-finite bend.
- **Remove rotation**, one migration, in this order:
  1. Convert any non-zero rotation into points, so a turned item keeps its look: for each line touching a turned item,
     write the side its turn brought the classic side to (`(classic + rotation/90) % 4` for a card; for a turned
     workflow, the circle point `(classic + 3·rotation/90) % 12`). Only where the line's point is still null.
     (Dev has no turned items today — checked 2026-12-24 — but prod might, so the conversion is kept.)
  2. Drop `steps.rotation`, `workflows.rotation`, `caches.rotation`; remove the DTO fields, validator
     (`RotationValidator`), mappers and `RotationTests`.
- Tests: `BaseApi.Tests/Board/PointTests` modelled on `WireBendTests`/`CacheBendTests` (write, read, null keeps, whole
  set, dropped unknown line, range refusal), plus a migration test for the conversion if the existing suite has a
  pattern for one (else note it in the handover as checked by hand on a copy).

### Acto: the cards

- **StepCard**: four handles, ids `p0..p3`, on their sides, all usable for both ends: React Flow
  `connectionMode={ConnectionMode.Loose}` on the board.
- **CacheNode**: the same four.
- **Workflow node**: a **circle** replaces the triangle. Twelve handles around it, ids `p0..p11`.
  - Look: the triangle's states carried over: stopped = slate fill and line with ■ inside; running = green ▶ inside a
    spinning dashed green ring (a circle now); selected / workflow hue = the halo; problem badge, unsaved mark, pick
    badge, ghost tag as today. Name and the run-state pill under it, as on the triangle.
  - Circle points not used by any line are hidden until the circle is hovered or a line is being drawn [mock]. Card
    points are always shown faintly and fully on hover [mock].
- Lines sharing one card side spread **16 px apart** along the side, sorted by where their other ends are [mock].
  **My call**: every end on that side counts, whatever its kind and whether its point is saved or null: on a step's
  left side, incoming wires and entry arrows spread together; on a cache's top, its cache lines spread together.
  So today's fan-outs and fan-ins open up slightly the day this ships, which is the approved mock's look.
  Circle points do not spread (twelve points are enough).

### Acto: drawing a line

- A drag starts on any point. The line goes from that point to the point it is dropped on.
- Dropping on a card's body (not on a point) takes that card's **nearest point** to the pointer [mock].
- What may connect is today's `connectionKind` rule, by node kind instead of handle id: step → step = wire, workflow →
  step = entry arrow, workflow ↔ cache = cache line (a drag started on the cache side is stored workflow → cache, as in
  the mock). Anything else is refused as today. A drag from a step onto the circle is **refused**, not reversed: the
  arrowhead must point the way the designer dragged, and the approved mock refuses it ("Nothing leads into a
  workflow"). The circle's body counts as a drop target (nearest circle point) for a drag that starts on a cache.
- A new line stores both points it was drawn with (never null).

### Geometry

- `wirePath.ts` already takes sides (`Sides { from, to }`), added for Rotate. The sides now come from the line's points
  instead of a turn: card side → its outward unit vector; circle point i → `(cos 30i°, sin 30i°)`, its spot on the
  circle's edge.
- Curve (the approved mock's): handles `k = max(40, |end − start| / 2.4)` along each end's outward direction, the end
  9 px short of the point for the head. **My call**: this replaces today's `max(40, |dx|/2)` for wires **and** React
  Flow's bezier offset for cache lines and entry arrows (`cacheNatural`), so every line shares one rule, as in the mock
  (cache lines have no head, so they end on the point). Classic lines change slightly. Tests that pin exact paths are
  updated.
- Bends keep working through `bent()`, now leaving each side straight out from it. Existing stored bends are kept.
- **Arrowhead**: tip on the point, pointing straight in along the end's inward direction, fixed (never along the curve).
  Wires and entry arrows have heads; cache lines have none, as today.

### Acto: hover and select, every line kind

One look for wires, entry arrows, cache lines, and their ghosts [user]:

- **Hover**: a soft glow in the line's own colour (wire: its condition colour; entry arrow: its ink, or its workflow's
  hue when the workflow is selected; cache line: the cache gold; ghost: the ghost-wire grey). This is mostly built
  (`board.css` 109–117); make the four kinds identical in size and strength, and make sure ghosts of every kind get it.
- **Selected (picked)**: the line thicker (3.6 board px, as the selected wire today) and the line and its head in the
  accent colour. Apply to entry arrows, cache lines and all ghosts, which today only change colour or not at all.
- The hit band stays `calc(14px / var(--zoom))` for every kind.

### Rotate removed from Acto

- Toolbar and selection-bar **Rotate** button, `board/turn.ts` (keep `sideVector` wherever the new code needs it),
  `rotation` on the model rows, `edits` turning code, `changes`/`merge` rotation keys, `data-rotation` CSS.
- Chat: `rotate_blocks` tool and its prompt rule removed; `read_board` drops `rotation`.
- Tests: `design/rotate.test.ts` and regression `39-rotate.spec.ts` removed.

### Ghosts, paste, merge, undo

- A ghost line keeps its points in the ghost store, so Restore brings it back at the same points.
- Paste: pasted lines keep their points (bends still start straight, as today).
- Merge: `from`/`to` points are layout (`LAYOUT` in `merge.ts` gains the point keys, loses `rotation`).
- Undo/Redo cover drawing with points as they cover drawing today.

### Chat

- New layout tool `set_line_points` (`{ kind: 'wire' | 'entry' | 'cache', ...ids, from?, to? }`, values as numbered
  above) so the chat can attach a line to other points on request; `read_board` shows each line's `from`/`to` (null
  shown as the classic point).
- Prompt rule, like bends: layout only, never move points unasked.

### Kibana picture (`diagramSvg`)

- Draws the workflow as a circle and every line from its points with the same geometry and fixed heads. A board with no
  points stored draws its lines where today's picture does, apart from the agreed curve change.

### Tests

- Vitest: point → spot/direction, spreading, nearest point on body drop, connectionKind by node kind, merge of points,
  ghosts keep points, changes send the point lists, diagramSvg with points.
- BaseAPI: `PointTests` (above), rotation tests removed.
- Headed regression **41** (`e2e/regression/41-connection-points.spec.ts`): draw a wire bottom → top, an entry arrow
  from a circle point, a cache line; Push; check Postgres (`e2e/db.ts`, SELECT only) for the stored points; reload and
  check they draw there; hover and select each of the three kinds and a ghost of each and check the glow/selected
  classes. Re-run regressions 8, 16, 17, 38, 40 and fix what the geometry change breaks.

### Rollout (dev)

BaseAPI image + migration first, then Acto (import the image into the `desktop-control-plane` node before the restart),
then restart the 18083 port-forward. Not pushed unless the user asks.

## Left to the builder

- Circle size and the exact handle placement around it; the circle's footprint in placement/overlap code (today's
  `TRI_SHAPE_W/H` = 92×60).
- Names of new helpers/files; how `toFlow` maps points to handle ids.
- The exact glow values, as long as all kinds match.

## Calls I made (for the user to check)

1. Points numbered as above; null = today's attachment point, so nothing moves and no data migration is needed for
   existing lines.
2. Twelve circle points; 16 px spread on a shared card side; circle points don't spread.
3. The mock's curve rule for every line kind (wires, entry arrows, cache lines), so classic lines change slightly.
7. The 16 px spread covers every end on a side, saved or not, wires and entry arrows together, so today's fan-outs open
   up slightly.
8. A drag from a step onto the circle is refused (as in the mock), not reversed.
4. Pasted lines keep their points.
5. A chat tool `set_line_points` replaces `rotate_blocks`.
6. Rotation is converted to points before its columns are dropped, in case prod has turned items.
