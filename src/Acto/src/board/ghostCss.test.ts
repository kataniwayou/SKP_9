import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
const weight = (sel: string): number => (sel.match(/\.[\w-]+/g) ?? []).length;
const css = readFileSync('src/board/board.css', 'utf8');
const rules = [...css.matchAll(/^([^{}\n@/][^{}]*)\{([^}]*)\}/gm)].map((m, i) => ({ sels: m[1]!.split(',').map((x) => x.trim()), body: m[2]!, i }));

describe('ghost triangle look', () => {
  it('a ghost triangle body rule outranks the stopped one (the slate outline must not win)', () => {
    const stopped = rules.find((r) => r.sels.includes('.tri.stopped .tri-body'))!;
    const ghost = rules.find((r) => r.sels.includes('.tri.ghost.stopped .tri-body'))!;
    expect(ghost.body).toContain('stroke: var(--ghost-line)');
    expect(ghost.body).toContain('stroke-dasharray');
    expect(ghost.body).toContain('fill: var(--b-node)');
    expect(weight('.tri.ghost.stopped .tri-body')).toBeGreaterThan(weight('.tri.stopped .tri-body'));
    expect(ghost.i).toBeGreaterThan(stopped.i);
  });
});

describe('selected ghost look [user, 2026-11-24]', () => {
  const find = (sel: string) => rules.find((r) => r.sels.includes(sel))!;
  it('a selected ghost step, cache and triangle show the blue picked frame, after (and outranking) the ghost outline', () => {
    const outline = find('.ghost .node');
    const sel = find('.ghost .node.sel');
    expect(sel.body).toContain('border-color: var(--card-sel)');
    expect(sel.body).toContain('var(--card-sel-soft)');
    expect(sel.i).toBeGreaterThan(outline.i);
    expect(weight('.ghost .node.sel')).toBeGreaterThan(weight('.ghost .node'));
    expect(find('.ghost .cache-chip.sel').body).toContain('border-color: var(--card-sel)');
    const tri = find('.tri.ghost.stopped.sel .tri-body');
    expect(tri.body).toContain('stroke: var(--card-sel)');
    expect(tri.i).toBeGreaterThan(find('.tri.ghost.stopped .tri-body').i);
  });
  it('a selected ghost is far less faded than an unselected one', () => {
    expect(find('.react-flow__node.ghost:has(.sel)').body).toMatch(/opacity: \.85/);
  });
});

describe('one hover glow and one selected look on every line kind [user, 2026-12-24]', () => {
  // a rule after a multi-line comment has the comment's last lines glued to its first selector, so match the end
  const find = (sel: string) => rules.find((r) => r.sels.some((s) => s.endsWith(sel)))!;
  const glow = /filter: drop-shadow\(0 0 calc\(1px \/ var\(--zoom, 1\)\) ([^)]+)\)\)?/;
  const kinds = [['.link-wire', '.wire'], ['.entry-edge', '.entry-line'], ['.cache-edge', '.cache-line']] as const;
  it('hovering a line, ghost or not, glows in its own ink', () => {
    expect(find('.link-wire:hover .wire').body).toMatch(glow);
    expect(find('.link-wire:hover .wire').body).toContain('currentColor');
    expect(find('.entry-edge:hover .entry-line').body).toContain('var(--on-paper-2)');
    expect(find('.cache-edge:hover .cache-line').body).toContain('var(--cache-line)');
    expect(find('.entry-edge.on:hover .entry-line').body).toContain('var(--hue, var(--accent))');
    const ghost = find('.link-wire.ghost:hover .wire');
    expect(ghost.sels).toEqual(expect.arrayContaining(['.entry-edge.ghost:hover .entry-line', '.cache-edge.ghost:hover .cache-line']));
    expect(ghost.body).toContain('var(--ghost-wire)');
  });
  it('every grab band is 14 screen px', () => {
    const band = find('.entry-edge .edge-hit');
    expect(band.sels.some((s) => s.endsWith('.link-wire .wire-hit'))).toBe(true);
    expect(band.sels).toContain('.cache-edge .edge-hit');
    expect(band.body).toContain('calc(14px / var(--zoom, 1))');
  });
  it.each(kinds)('a picked %s line, ghost or not, is 2.8 wide (thinner [user, 2026-12-25]) in its own colour (never the accent), outranking hover and hue', (k, line) => {
    // a cache line's dots also keep a least size on screen [user, 2026-12-26]
    const wide = k === '.cache-edge' ? /stroke-width: max\(2\.8px, calc\(1\.7px \/ var\(--zoom, 1\)\)\);/ : /stroke-width: 2\.8;/;
    for (const g of ['', '.ghost']) {
      const r = find(`${k}${g}.sel ${line}`);
      expect(r.body).not.toContain('stroke:');
      expect(r.body).toMatch(wide);
    }
    // [user, 2026-12-24: the accent read as an entry-condition colour] no rule paints a picked line in the accent
    for (const r of rules) if (r.sels.some((s) => s.includes('.sel') && s.endsWith(line))) expect(r.body).not.toContain('var(--accent)');
    const hovered = find(`${k}.sel:hover ${line}`);
    expect(hovered.body).toMatch(wide);
    const hover = rules.filter((r) => r.sels.some((s) => s.startsWith(`${k}.on:hover`) && s.endsWith(line)));
    for (const h of hover) expect(hovered.i).toBeGreaterThan(h.i);
  });
  it('a picked line, any kind, ghost or not, wears the neutral halo under it: two thin soft ink bands, at least 4 and 2.5 screen px [user, 2026-12-25: thinner]', () => {
    const hidden = find('.line-halo');
    expect(hidden.body).toContain('stroke: transparent');
    expect(hidden.body).toContain('pointer-events: none');
    const outer = find('.sel .line-halo.outer'), inner = find('.sel .line-halo.inner');
    expect(outer.body).toContain('stroke: var(--sel-halo-soft)');
    expect(outer.body).toContain('max(4px, calc(4px / var(--zoom, 1)))');
    expect(inner.body).toContain('stroke: var(--sel-halo-strong)');
    expect(inner.body).toContain('max(2.5px, calc(2.5px / var(--zoom, 1)))');
  });
});

describe('the cursor while a line is drawn follows the drop [user, 2026-12-24: "no entrance" icon on a legitimate point]', () => {
  const find = (sel: string) => rules.find((r) => r.sels.some((s) => s.endsWith(sel)));
  const drawingCursor = () => rules.find((r) => r.sels.includes('.board.drawing .react-flow__handle.port.input'));
  it('at rest an input point still says not-allowed (no line can start there)', () => {
    expect(find('.board .react-flow__handle.port.input')!.body).toContain('cursor: not-allowed');
  });
  it('while drawing, every point, input points too, shows the crosshair, outranking the rest rule', () => {
    const r = drawingCursor()!;
    expect(r).toBeDefined();
    expect(r.sels.some((s) => s.endsWith('.board.drawing .react-flow__handle.port'))).toBe(true);
    expect(r.body).toContain('cursor: crosshair');
    expect(weight('.board.drawing .react-flow__handle.port.input')).toBeGreaterThan(weight('.board .react-flow__handle.port.input'));
  });
  it('while drawing, the point React Flow would refuse the drop on says not-allowed, outranking the crosshair', () => {
    const sel = '.board.drawing .react-flow__handle.port.connectingto:not(.valid)';
    const r = find(sel)!;
    expect(r).toBeDefined();
    expect(r.body).toContain('cursor: not-allowed');
    expect(r.i).toBeGreaterThan(drawingCursor()!.i);
  });
});
