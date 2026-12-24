# Handover 2026-12-24 (night): Acto Turbo Flow look

Branch `feature/acto`, pushed through `be80af28`. Acto on dev: `index-ClnlTJS1.js` (port-forward `svc/acto 18083:8080`).

## What the user asked

- React Flow's Turbo Flow example (reactflow.dev/examples/styling/turbo-flow), kept in Acto's colours.
- The card's heart outside, at its upper-right corner; lines that don't touch the cards. Then: gap 8 px, the heart should beam.
- The running workflow in the mock's style.
- Toolbox cards identical to the board's (steps, the workflow as a circle, the cache block).
- The turning frame on a picked card was not liked; the user chose the picked line's halo instead.

Mock (Design canvas): https://claude.ai/artifact/9MunYhxDN8C4P1Yhki9yaC. Artboards: Main (the board), Selected (alternatives A–D,
not chosen), Halo (chosen: a picked card wears the picked line's halo).

## What was built

| Commit | What |
|---|---|
| `a840b120` | Gradient frame and glow on step and cache cards; heart badge outside the upper-right corner that beams while live; points and line ends 8 px out; turning green gradient ring on a running workflow circle; toolbox step cards with the same frame and badge |
| `03e80a70` | A picked card: the frame stays still, with the picked line's neutral halo (2 px `--sel-halo-strong`, 5 px `--sel-halo-soft`) |
| `be80af28` | Toolbox: heart centred in its badge (an old `margin-left: auto` pushed it right); Create items as on the board: the workflow is its stopped circle, the cache is the gold block |

Where things live:

- **Tokens** (`src/tokens.css`, both theme blocks, as the token test requires):
  - frame colours: `--tf-1..3` (pink #FF0072, violet #7C3AED, blue #2563EB) and `--tf-run-1..3` (greens);
  - shadows: `--sh-tf*`, `--sh-badge`, `--wf-glow`;
  - beam steps: `--beam-0..3`;
  - `--tf-ang`: defined only so the token test passes; the real value is the `@property` in board.css.
- **Cards** (`src/board/board.css`, the block headed "Turbo Flow look"):
  - The frame is a `padding-box` white plus `border-box` conic gradient under a 2 px transparent border.
  - `.node` and `.cache-chip` are now `box-sizing: border-box`, so a card is exactly its node's size.
  - Card handles moved out with `right/left/top/bottom: -10px` (the 8 px gap plus the 2 px border).
- **Gap:** `LINE_GAP = 8` in `src/board/points.ts`.
  - `edges/lineEnds.ts` `endOn` offsets each line end by `dir * LINE_GAP`.
  - `CircleNode` places its 12 handles on a circle `2 * LINE_GAP` wider.
- **Heart:** `StepCard` wraps `HealthDot` in `.heart-badge > .heart-in`, which is gone from the header.
  - The beam is a `box-shadow` animation on the badge (`:has(.health-dot[data-health="healthy"])`), in the same 1.4 s rhythm as app.css's `heartbeat`.
  - Box-shadow, not a transform, so it creates no compositor layer (see the 11-26 black-flash note in HealthDot).
- **Running circle:** `.tri-ring` is now an HTML span: a conic gradient, masked to a 3.5 px ring, turned by animating `--tf-ang` (`tf-spin`).
  - The class name `tri-ring` is kept, so the Board test and the motion e2e still find it.
  - The body gets `filter: drop-shadow(var(--wf-glow))`.
- **Multi-pick number:** it moved to the card's upper-left (`.node .pick-no`), because the heart holds the upper-right.

## Traps hit

- The circle's 6 o'clock point, 8 px out, sat on the workflow's name and caught clicks meant for it (spec 45 timed out clicking `.tri-nm`). Fixed with `.tri-nm { margin-top: 15px }`. The name and pill now overflow `WORKFLOW_H` (72 + 44) by about 2 px; nothing visible.
- **Selection border:** `.node.sel { border-color: accent }` from older rules hid the gradient. The Turbo rules set `border-color: transparent` on picked cards.
- **Ghosts:** a picked ghost keeps the dashed accent border, through `.ghost .node.sel` (0,3,0), and box-select e2e checks it.
- **Cache halo:** `.cache-chip:not(.failed)` has the same specificity as `.cache-chip.sel`, so its shadow had to be split out, or it overrode the picked halo.
- **Moving the view with a real mouse:** in Playwright a drag that starts on a node or line moves it. Check `elementFromPoint` is `react-flow__pane` first. A draft I moved by mistake this way was discarded in the Playwright browser only; nothing was pushed to BaseAPI.

## Tests

- **Unit and typecheck:** vitest 1453 passed; tsc clean.
- **e2e passing on the final build:** 45, 46, 44, motion, create, delete, discard, draft, operate, overlap.
- **e2e passing with the halo, before `be80af28`:** box-select and inspector. Spec 10 passed only on the first build.
- **Spec 45 flake:** it failed twice when run together with other specs (once at its entry-arrow count, line 70, once at the `.tri-nm` click, which was fixed), and passes alone. The order-sensitivity is not explained yet.
- **Not run:** the full `e2e/regression` suite.

## Open

- Run the full regression headed and look into spec 45's order-sensitivity.
- The heart is read as the processor's health; the user didn't object.
- Schema and processor cards (Schemas mode) keep their old look; the user hasn't asked.
- Leftovers from the earlier handovers stand: stale bend fields in `src/api/schema.d.ts` and `openapi/baseapi.v1.json`; a wire dropped on a card's middle takes the top point.
