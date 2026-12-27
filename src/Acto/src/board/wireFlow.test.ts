import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

// A dash offset that takes a new value every frame made Chrome's GPU process keep something for each one: about 20 handles and
// 8 MB a minute with 18 running lines, not given back on leaving the page (measured 2026-12-27). A few repeating offsets don't.
const css = readFileSync('src/board/board.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

test('moving dashes repeat 22 half-pixel positions, never a new offset every frame', () => {
  const uses = css.match(/animation:[^;}]*wire-flow[^;}]*/g) ?? [];
  expect(uses).toHaveLength(2);
  for (const use of uses) expect(use).toMatch(/\bsteps\(22\)/);
  expect(css).toMatch(/@keyframes wire-flow \{ to \{ stroke-dashoffset: -11; \} \}/);
});

test('no other keyframes move a dash offset', () => {
  expect(css.match(/stroke-dashoffset/g)).toHaveLength(1);
});
