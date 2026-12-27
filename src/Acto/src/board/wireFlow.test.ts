import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

// Every new dash pattern (offset or zoom level) made Chrome's GPU process keep something: about 20 handles a minute with 18 running
// lines, not given back on leaving the page, and the same again while zooming (measured 2026-12-27). Few repeating patterns don't.
const css = readFileSync('src/board/board.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

test('moving dashes repeat 11 one-pixel positions, never a new offset every frame', () => {
  const uses = css.match(/animation:[^;}]*wire-flow[^;}]*/g) ?? [];
  expect(uses).toHaveLength(2);
  for (const use of uses) expect(use).toMatch(/\bsteps\(11\)/);
  expect(css).toMatch(/@keyframes wire-flow \{ to \{ stroke-dashoffset: -11; \} \}/);
});

test('no other keyframes move a dash offset', () => {
  expect(css.match(/stroke-dashoffset/g)).toHaveLength(1);
});

test('while the board zooms, running lines and cache lines are solid', () => {
  expect(css).toMatch(/\.board\.zooming :is\(\.link-wire \.wire\.running, \.entry-line\.running, \.cache-line\) \{ stroke-dasharray: none; \}/);
});
