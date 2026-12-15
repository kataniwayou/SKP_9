# Acto top bar: one uniform strip (design)

Approved 2026-12-15 by the user ("apply the proposal B"). Mock: https://claude.ai/artifact/XuQxKGAKWg5AqpLNkRuPKF (Proposal B, states 1-4).

## Why

The top bar's buttons were added one feature at a time (Layers, Show, Board only, Discard, Pull, Push ▾, Take stored,
Keep mine, theme), so each has its own look: a solid pink Layers, a red badge on Show, outlined Board only, grey disabled
Discard/Push, and the theme switch among the push buttons. The bar should read as one designed strip.

## Goals / non-goals

- Goal: two groups with one button style. **View** (Layers ▾ · Show ▾ · Board only) sits left, right after the logo.
  **Changes** (Discard · Pull · Push ▾) sits right. The theme switch is an icon at the far right.
- Goal: one "on" look (a soft accent fill) and one solid button (Push, only when there is something to push).
- Goal: the conflict buttons appear together in one amber group, with what happened in words.
- Non-goal: adding, removing or renaming an action, or changing what any of them does. The one behaviour change is that
  Push is disabled while rows are in conflict. Push already stops on a conflict, so it only says so earlier.
- Anti-goal: a second style creeping back in, such as a solid fill for "on" or a red count that isn't a problem.

## Approaches

- **A**: the same groups, all on the right as today. Least layout change, but it is still one row of eight controls.
- **B (chosen)**: view controls left after the logo, changes right, theme icon far right. It separates "what I see"
  (never sent to BaseAPI) from "what I send".

## The design

- Group: a white box (`--card`, 1px `--line`, radius 9, padding 3, gap 2). Buttons inside it have no border, are 28px
  tall, padding 0 10, radius 6, 12.5px `--sans` weight 500, with a 14px stroke icon before the word. Menus end in a 10px
  chevron icon (no "▾" glyph).
- On: `--accent-soft` background, accent ink (Layers with Metrics on, Show when not the default, Board only while on,
  where it reads "Restore layout"). Disabled: muted ink, no background.
- Counts: a mono 10.5px pill (`.n`): grey normally, white inside the solid Push, red only for orphan schemas (Show's
  `schemas-n`). Visually hidden " · " text sits before a pill, so accessible names stay "Push · 5" and "Layers · 1".
  Layers shows no pill at 0 (name "Layers").
- Push: solid accent with white ink when it can push; its ▾ list toggle is joined to it as before (split button).
  Disabled when nothing changed, while saving, while blocked, **or while rows are in conflict** (title says to settle them
  first).
- Conflicts: while `stale().length > 0`, an amber group (`--dirty-bg`/`--warn` tones) sits just left of the Changes group:
  "N changed elsewhere", then Take stored and Keep mine. The buttons no longer carry the count.
- Theme: a 30px square icon button (moon in light, sun in dark). Its `aria-label` and title are the theme it switches to
  ("Dark" / "Light"), as the text was before.
- The bar wraps as today on narrow windows.

## Left to the builder

The exact icon paths, the dark-theme tones (taken from the existing tokens), and updating the tests that pin the old text
or sizes (regression 25's one-size check becomes: every button in a group is 28px on one line, the groups in the order
View, [Conflicts], Changes, then theme).
