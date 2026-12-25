# Handover 2026-12-25: Acto step card readable when zoomed out

Branch `feature/acto`, pushed through `453b1d7e`. Acto on dev: `index-DBNM8-I3.js` (`453b1d7e`) (port-forward `svc/acto 18083:8080`).

## What the user asked

- The card's text, the processor square, the entry-condition pill and the heart were unclear when the board was zoomed out.
- Several zooms mocked for approval. Then:
  - from 50% down, thinner and sharper text;
  - the connection points and chevrons in the mock too;
  - a question on how the letter size changes with zoom (it is not linear; see below);
  - the text of the mock's plain note looked clear: "make column C with the same params";
  - at 25% the text needs a gap from the frame.
- Picked option C, "always 13 px on screen", and asked for it to be built.
- On the real board, the top and bottom chevrons sat on the name's second line when zoomed out. The user chose to hide them there (points and lines stay).
- After deploy: "50% and up: the full card" (the switch was 60%).
- Then: "40% and up: the full card, you can make the font smaller".

Mock (Design canvas): https://claude.ai/artifact/9Mch8h7uwMGoq6v258DL31. One card at 100/70/50/35/25%, in four columns: Today, A crisper, B grows as you zoom out, C always 13 px on screen (chosen). The mock still switches C at 60%; the build switches at 40%.

## What was built

| Commit | What |
|---|---|
| `a8d5502f` | Option C: card text 13 px on screen at every zoom; name-only card when far; heart, chevrons, points and step lines grow with the zoom; spec 47 sizes from the zoom |
| `51c39db9` | The full card from 50% up, name-only below (`FAR_ZOOM` 0.6 → 0.5) |
| `453b1d7e` | The full card from 40% up (`FAR_ZOOM` 0.4). Card text stops growing at 20 board px (65%) and shrinks with the board below that; the full card's name may take two lines; the name-only card carries the same size on. Below 65% (`capped`) the top and bottom chevrons hide and the name keeps clear of the side chevrons, on the full card too |

How it works:

- **Zoom:** Board.tsx already set `--zoom` on the `.board` element on every move. `setZoomVar` now also toggles two classes: `.board.capped` when `zoom < CAPPED_ZOOM` (13 / 20 = 0.65) and `.board.far` when `zoom < FAR_ZOOM` (0.4). All are set on the element, never React state, so zooming re-renders nothing.
- **Text:** `.node .sp2, .node .sn` are Inter 400 in `--b-card-ink` (#4B5065, a new token in both theme blocks), at `min(13px / zoom, 20px)`: 13 px on screen down to 65%, then shrinking with the board. The processor name and the step name are the same size. The step name wraps to at most two lines (it used to end in "…").
- **Capped (below 65%):** a two-line name reaches the card's edges, so the top and bottom chevrons hide (points and lines stay) and the body pads `2px + --mk + 3px` on each side, clear of the side chevrons.
- **Far card:** below 40%, in the block at the end of `src/board/board.css`:
  - the header hides;
  - the processor's colour is a band on the left (`::before`, colour from `--proc`, which StepCard now sets inline on `.node`);
  - the name wraps to at most two centred lines, padded `--pad` = max(6px, 2.5px / zoom) from the frame and clear of the side chevrons;
  - its size is `min(13px / zoom, 20px, (88px − 2·pad) / 2.4)`: the full card's size carried on, so there is no jump at the switch, and smaller only if two lines would not keep the gap.
- **Growing parts:** each is `clamp(floor, k / zoom, cap)` in board px, so on screen it shrinks, holds at k px through the middle zooms, then shrinks again:
  - heart `--ht`: 17 → 34, k 11; the badge is `--ht` + 13;
  - chevrons `--mk` (unitless, on `.node`): 12 → 24, k 7. The stroke is worked out in viewBox units from `--mk-line` (2.2 → 4.5);
  - points: 6 → 18 px across, ring 1.5 → 3 px. A hovered card's point is 7.5 → 21. Size, never `scale`, so the centre stays on the line's end;
  - step lines `--wire-w`: 2.2 → 5 px. Hover adds 0.5 px, a picked line adds 1.4 px.
- **Fixed sizes:** the square is 20 px, the pill 22 px (they were 16 and 18).
- **Fonts:** `index.html` loads Inter 400, and IBM Plex Mono 600/700 for the square and pill letters (they were synthesized from 500).

## Sizes on screen (step name)

| Zoom | Full or name-only | Name on screen |
|---|---|---|
| 100%, 70% | full card | 13 px |
| 64% | full card | 12.8 px; top and bottom chevrons hidden from here down |
| 50% | full card | 10 px, up to two lines |
| 40% | full card | 8 px, up to two lines |
| 39% | name-only | 7.8 px |
| 25% | name-only | 5 px |

Names still cut ("…") on the dev board's 31 steps: 3 from 64% to 40% (all 25+ characters, such as `split-archiveexpander-step`), 6 at 39%, 9 at 25%. The name-only card cuts more because its side chevrons grow and take width.

## Traps hit

- **Name didn't wrap:** at 50% (the first far zoom then) the name stayed on one line and was clipped. A flex item's minimum width is its content, so the far `.sn` needs `width: 100%; min-width: 0`.
- **Chevrons on the text:** side chevrons sat on the name until the far padding reserved `2px + --mk + pad / 2` on each side. That is why `--mk` moved from `.pt-mark` to `.node`.
- **Token test:** `tokens.test.ts` requires every `var(--x)` to be a theme token. The card's working variables (`--wire-w`, `--ht`, `--mk`, `--mk-line`, `--band`, `--pad`, `--proc`) were added to its exemption list, beside `--zoom`.
- **Mock script:** an apostrophe ("can't") in a single-quoted string in the mock's script blanked the whole canvas. Run the mock's `renderVals` in node before publishing.
- **Zooming in Playwright:** the mouse wheel didn't zoom (the first step was off screen). Setting `localStorage['acto.view']` (`x`, `y`, `zoom`) and reloading works. The Playwright browser's view was put back afterwards.
- **Dev server port:** `TaskStop` on `npx vite` left node holding port 5181. It was stopped by PID.

## Tests

- **Unit and typecheck:** vitest 1448 passed (new `src/board/zoomCard.test.ts`); tsc clean.
- **e2e on `a8d5502f`:** 41, 43, 44, 45, 47, board, create, motion, 1-build, 2-shared, 3-drafts all passed. Teardown left no e2e- rows and no real row changed.
  - Spec 47 first failed on the 5 px point. It now expects a point of `clamp(6, 6 / zoom, 18)` and a chevron centre of `(4 + mark / 2)` board px in, both from the board's `--zoom`.
- **`51c39db9`:** unit tests only, plus a look on the real board (full card at 50%, name-only at 49%). Specs that read `.sp2` or `.cond-pill` use `toHaveText`, which works while the header is hidden.
- **`453b1d7e`:** vitest 1448 passed; e2e 43, 44, 45, 47 passed (teardown clean). On the real board, a script checked every step at 100/64/50/40/39/25%: no name overlaps a chevron.
- **Not run:** the full `e2e/regression` suite.

## Open

- **Not scaled with the zoom:** the entry-arrow and cache lines, the key labels under cards, and the workflow circle's points. At 25% the entry and cache lines are thinner than the step lines.
- **Long names:** names of 25+ characters still end in "…" (see the table). On the name-only card, keeping the side chevrons at their floor size, or allowing three lines, would make room.
- **The mock** still shows the switch at 60%, 13 px text everywhere and the overlapping top and bottom chevrons; only the build has the final rules.
