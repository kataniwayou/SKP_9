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
  it('sets the card text 13 px on screen up to 20 board px, Inter Regular, in the card ink; the name may take two lines', () => {
    const t = body('.node .sp2');
    expect(t).toContain('font-size: min(calc(13px / var(--zoom, 1)), 20px)');
    expect(t).toContain('font-weight: 400');
    expect(t).toContain('color: var(--b-card-ink)');
    expect(body('.node .sn')).toContain('-webkit-line-clamp: 2');
  });
  it('far: hides the header, keeps the name inside the frame with a gap', () => {
    expect(body('.board.far .node .bn-header')).toContain('display: none');
    const n = body('.board.far .node .sn');
    expect(n).toContain('-webkit-line-clamp: 2');
    expect(n).toContain('min(calc(13px / var(--zoom, 1)), 20px, calc((88px - 2 * var(--pad)) / 2.4))');
    expect(body('.board.far .node .bn-body')).toContain('padding: var(--pad)');
    expect(body('.board.far .node::before')).toContain('background: var(--proc)');
  });
  it('grows the heart, chevrons, points and step lines as the board shrinks, between a floor and a cap', () => {
    expect(body('.node .heart-badge')).toContain('clamp(17px, calc(11px / var(--zoom, 1)), 34px)');
    expect(body('.node')).toContain('clamp(12, calc(7 / var(--zoom, 1)), 24)');
    expect(css).toContain('--pt-d: clamp(6px, calc(6px / var(--zoom, 1)), 18px)');
    expect(body('.board .node .react-flow__handle.port')).toContain('width: var(--pt-d)');
    expect(css).toContain('--wire-w: clamp(1.4px, calc(1px / var(--zoom, 1)), 4px)');
  });
});

describe('capped and far cards keep the name clear [user, 2026-12-25]', () => {
  it('below 65% hides the top and bottom chevrons (points stay) and pads the name past the side chevrons', () => {
    const rules = [...css.matchAll(/^([^{}\n@/][^{}]*)\{([^}]*)\}/gm)];
    expect(CAPPED_ZOOM).toBeCloseTo(0.65, 5);
    expect(isCapped(0.64)).toBe(true);
    expect(isCapped(0.65)).toBe(false);
    expect(isCapped(0.3)).toBe(true); // far is always capped
    const hide = rules.find((r) => r[1]!.includes('.board.capped .node .pt-mark.s1') && r[1]!.includes('.board.capped .node .pt-mark.s3'));
    expect(hide?.[2]).toContain('display: none');
    expect(rules.some((r) => /\.board\.(far|capped)/.test(r[1]!) && /react-flow__handle/.test(r[1]!) && /display: none/.test(r[2]!))).toBe(false);
    expect(rules.filter((r) => r[1]!.trim() === '.board.capped .node .bn-body').pop()![2]).toContain('var(--mk) * 1px');
    const pad = rules.filter((r) => r[1]!.trim() === '.board.far .node .bn-body').pop()![2]!;
    expect(pad).toContain('var(--mk) * 1px');
  });
});

describe('step wire tips [user, 2026-12-25, mock Kenu9Y2i7nEmYKpV5dsuGG]', () => {
  it('draws each tip as the point it meets: paper fill, solid ring, same size; the hovered card\'s tips as its hovered points', async () => {
    const tip = body('.board .wire-tip');
    expect(tip).toContain('fill: var(--paper)');
    expect(tip).toContain('stroke: var(--tf-point)');
    expect(tip).toContain('stroke-width: var(--pt-b)');
    expect(tip).toContain('r: calc(var(--pt-d) / 2 - var(--pt-b) / 2)');
    const { tipHotRule } = await import('./Board');
    expect(tipHotRule('step:a"b')).toBe('.board .wire-tip[data-node="step:a\\"b"] { r: calc(var(--pt-d-hot) / 2 - var(--pt-b) / 2); stroke: var(--accent); }');
    const tokens = readFileSync('src/tokens.css', 'utf8');
    expect(tokens).not.toMatch(/--tf-point: rgba/);
  });
});
