import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CAPPED_ZOOM, FAR_ZOOM, isCapped, isFar } from './Board';

const css = readFileSync('src/board/board.css', 'utf8');
const body = (sel: string): string => {
  const m = [...css.matchAll(/^([^{}\n@/][^{}]*)\{([^}]*)\}/gm)].filter((r) => r[1]!.split(',').map((x) => x.trim()).includes(sel));
  expect(m.length, sel).toBeGreaterThan(0);
  return m[m.length - 1]![2]!;
};

describe('step card when zoomed out [user, 2026-12-25, option C]', () => {
  it('shows the full card at 30% and up, name-only below', () => {
    expect(FAR_ZOOM).toBe(0.3);
    expect(isFar(0.29)).toBe(true);
    expect(isFar(0.3)).toBe(false);
    expect(isFar(0.4)).toBe(false);
    expect(isFar(0.5)).toBe(false);
    expect(isFar(1)).toBe(false);
  });
  it('sets the card text 13 px and the name 14 px on screen up to 20 board px, Inter Tight Regular, in the card ink; the name may take two lines', () => {
    const t = body('.node .sp2');
    expect(t).toContain('font-size: min(calc(13px / var(--zoom, 1)), 20px)');
    expect(t).toContain('font-weight: 400');
    expect(t).toContain('color: var(--b-card-ink)');
    expect(t).toContain('font-family: var(--sans)');
    expect(css).toContain('.node .sn { font-size: min(calc(14px / var(--zoom, 1)), 20px); }');
    expect(css).toContain('.node .sn { min-width: 0; white-space: normal; overflow-wrap: break-word; text-align: center; line-height: 1.2; display: -webkit-box; -webkit-line-clamp: 2;');
  });
  it('far: hides the header, keeps the name inside the frame with a gap', () => {
    expect(body('.board.far .node .bn-header')).toContain('display: none');
    const n = body('.board.far .node .sn');
    expect(n).toContain('-webkit-line-clamp: 2');
    expect(n).toContain('min(calc(14px / var(--zoom, 1)), 20px, calc((88px - 2 * var(--pad)) / 2.4))');
    expect(body('.board.far .node .bn-body')).toContain('padding: var(--pad)');
    expect(body('.board.far .node::before')).toContain('background: var(--proc)');
  });
  it('grows the heart, chevrons, points and step lines as the board shrinks, between a floor and a cap', () => {
    expect(body('.node .heart-badge')).toContain('clamp(17px, calc(11px / var(--zoom, 1)), 34px)');
    expect(body('.node')).toContain('clamp(12, calc(7 / var(--zoom, 1)), 24)');
    expect(css).toContain('.board .node .react-flow__handle.port { width: clamp(6px, calc(6px / var(--zoom, 1)), 18px)');
    expect(css).toContain('--wire-w: clamp(1.4px, calc(1px / var(--zoom, 1)), 4px)');
  });
});

describe('capped and far cards keep the name clear [user, 2026-12-25]', () => {
  it('below 70% hides the top and bottom chevrons (points stay) and pads the name past the side chevrons', () => {
    const rules = [...css.matchAll(/^([^{}\n@/][^{}]*)\{([^}]*)\}/gm)];
    expect(CAPPED_ZOOM).toBeCloseTo(0.7, 5);
    expect(isCapped(0.69)).toBe(true);
    expect(isCapped(0.7)).toBe(false);
    expect(isCapped(0.3)).toBe(true); // far is always capped
    const hide = rules.find((r) => r[1]!.includes('.board.capped .node .pt-mark.s1') && r[1]!.includes('.board.capped .node .pt-mark.s3'));
    expect(hide?.[2]).toContain('display: none');
    expect(rules.some((r) => /\.board\.(far|capped)/.test(r[1]!) && /react-flow__handle/.test(r[1]!) && /display: none/.test(r[2]!))).toBe(false);
    expect(rules.filter((r) => r[1]!.trim() === '.board.capped .node .bn-body').pop()![2]).toContain('var(--mk) * 1px');
    const pad = rules.filter((r) => r[1]!.trim() === '.board.far .node .bn-body').pop()![2]!;
    expect(pad).toContain('var(--mk) * 1px');
  });
});

describe('one circle at a point [user, 2026-12-25]', () => {
  it('stops a step wire at the point\'s outer edge, which follows the point\'s size in board.css', async () => {
    const { pointRadius } = await import('./edges/lineEnds');
    expect(css).toContain('.board .node .react-flow__handle.port { width: clamp(6px, calc(6px / var(--zoom, 1)), 18px)');
    expect(pointRadius(2)).toBe(3);
    expect(pointRadius(1)).toBe(3);
    expect(pointRadius(0.5)).toBe(6);
    expect(pointRadius(0.25)).toBe(9);
  });
  it('stops every line at the rim of the point it meets: a step card\'s grows with zoom out, a cache\'s and a circle\'s are 5 px', async () => {
    const { atRim, rimOf } = await import('./edges/lineEnds');
    expect(rimOf('step', 0.5)).toBe(6);
    expect(rimOf('cache', 0.5)).toBe(2.5);
    expect(rimOf('workflow', 0.25)).toBe(2.5);
    expect(atRim({ at: { x: 10, y: 20 }, dir: { x: -1, y: 0 } }, 3)).toEqual({ at: { x: 7, y: 20 }, dir: { x: -1, y: 0 }, on: { x: 10, y: 20 } });
    expect(css).toMatch(/\.cache-chip \.react-flow__handle\.port, \.tri \.react-flow__handle\.port \{ width: 5px; height: 5px;/);
  });
});

describe('one card style [user, 2026-12-25, mock 3LoXKahZspotH7wBPPCt7d]', () => {
  it('gives step, cache and workflow React Flow\'s thin border in their own colour, blue when picked, a green fill when running', () => {
    expect(css).toContain('.node, .cache-chip, .node.running, .cache-chip:not(.failed) { border: 1px solid var(--k-step); border-radius: 8px; background: var(--b-node); box-shadow: none; }');
    expect(css).toContain('.cache-chip, .cache-chip:not(.failed) { border-color: var(--k-cache); }');
    expect(css).toContain('.node.sel, .node.running.sel, .cache-chip.sel, .cache-chip.sel:not(.failed) { border-color: var(--card-sel); box-shadow: 0 0 0 1px var(--card-sel), 0 0 0 5px var(--card-sel-soft), var(--rf-sel-sh); }');
    expect(css).toContain('stroke: var(--k-wf); stroke-width: 1;');
    expect(css).toContain('.tri.running .tri-body { fill: var(--run-fill); }');
    // the running ring spins again [user, 2026-12-25: "bring the spinning ring back"]; only the halo stays hidden
    expect(css).toContain('.tri-halo { display: none; }');
    expect(css).not.toMatch(/\.tri-ring[^{]*\{[^}]*display: none/);
    expect(css).toContain('stroke: var(--pt-ring); stroke-width: var(--pt-bw);');
    expect(css).toContain('.node .react-flow__handle.port.react-flow__handle-right, .cache-chip .react-flow__handle.port.react-flow__handle-right { right: -1px; }');
  });

  it('[user, 2026-12-25] darker lines, the point over its chevron, a picked card readable in dark, a lighter dark board', () => {
    const tokens = readFileSync('src/tokens.css', 'utf8');
    expect(tokens).toContain('--k-step: #C4C8D2; --k-wf: #8C97AE; --k-cache: #C4A954;');
    // one blue for a picked item, dev and prod alike [user, 2026-12-25]
    expect(tokens).toContain('--card-sel: #2563EB; --card-sel-soft: rgba(37, 99, 235, .16);');
    expect(tokens).toContain('--card-sel: #60A5FA; --card-sel-soft: rgba(96, 165, 250, .26);');
    expect(tokens).not.toMatch(/data-env[^{]*\{[^}]*--card-sel/);
    expect(tokens).toContain('--paper: #3A3F4B; --dot: #575E71;');
    // the chevron (z-index 2) and its white halo cut the hovered point's near side: the point sits above it
    expect(css).toContain('.tri .react-flow__handle.port { --pt-bw: 1px; background: none; border: 0 none; z-index: 3; }');
    expect(css).toContain('.pt-mark { position: absolute; pointer-events: none; overflow: visible; z-index: 2; }');
    expect(css).toContain('.tri:hover .react-flow__handle.port > .pt-ring circle { stroke: var(--card-sel); }');
  });

  it('[user, 2026-12-25] the point is an SVG ring (round at any size), a picked card 2 px in dark', () => {
    expect(css).toContain('.react-flow__handle.port > .pt-ring circle { cx: 50%; cy: 50%; r: calc(50% - var(--pt-bw) / 2);');
    // 2 px and a soft halo in both themes now [user, 2026-12-25]
    expect(css).toContain('.tri.sel .tri-body, .tri.running.sel .tri-body { stroke: var(--card-sel); stroke-width: 2;');
    expect(css).toContain('.tri.sel .tri-halo { display: block; fill: var(--card-sel-soft); }');
  });
});

describe('a running workflow in prod\'s pink [user, 2026-12-25, option B of mock 8qerFxih3RBi1y9BL618Jy]', () => {
  const tokens = readFileSync('src/tokens.css', 'utf8');
  const rule = (sel: string) => { const i = tokens.indexOf(`${sel} {`); expect(i).toBeGreaterThan(-1); return tokens.slice(i, tokens.indexOf('}', i)); };
  it('prod light and dark set the ring, fill, play mark, label and glow pink; dev keeps the greens', () => {
    const light = rule('[data-env="prod"]'), dark = rule('[data-theme="dark"][data-env="prod"]');
    expect(light).toContain('--tf-run-1: #D6005F; --tf-run-2: #FF0072; --tf-run-3: #FF9CC6;');
    expect(light).toContain('--run-fill: #FFF0F6; --run-play: #E0006A;');
    expect(light).toContain('--on-paper-run: #C2005A;');
    expect(dark).toContain('--tf-run-1: #D6005F; --tf-run-2: #FF6FAE; --tf-run-3: #FFC2DD;');
    expect(dark).toContain('--run-fill: #2E0F1F; --run-play: #FF6FAE;');
    for (const d of [rule('[data-env="dev"]'), rule('[data-theme="dark"][data-env="dev"]')]) expect(d).not.toContain('--tf-run');
    // the ring, body and play mark read these tokens
    expect(light).toContain('--ring-run: #FF0072;');
    expect(dark).toContain('--ring-run: #FF6FAE;');
    // the dashed spinner's colour [user, 2026-12-25: "for prod spinner is pink"]
    expect(css).toMatch(/\.tri-ring \{[^}]*stroke: var\(--ring-run\);[^}]*stroke-dasharray: 8 5;[^}]*animation: tri-spin/);
    expect(css).toContain('.tri.running .tri-body { fill: var(--run-fill); }');
    expect(css).toContain('.tri-play { fill: var(--run-play); }');
  });
});

describe('a step point\'s grab zone [user, 2026-12-26]', () => {
  it('grows as the hovered point does when zoomed out, its size and its lean by the same factor', () => {
    expect(css).toContain('.board .node { --zone: clamp(1, calc(1 / var(--zoom, 1)), 2.8); }');
    expect(css).toContain('.board .node .react-flow__handle.port::after { width: calc(24px * var(--zone)); height: calc(24px * var(--zone)); }');
    expect(css.match(/5px \* var\(--zone, 1\)/g)).toHaveLength(4);
  });
});
