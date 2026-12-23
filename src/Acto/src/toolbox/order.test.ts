import { describe, expect, it } from 'vitest';
import { inOrder, landingY, moveItem, readToolboxOrder, shiftY, writeToolboxOrder } from './order';

const mem = (): Storage => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } } as unknown as Storage; };

describe('toolbox order', () => {
  it('reads back what it wrote; junk, none or no storage is no order', () => {
    const s = mem();
    expect(readToolboxOrder(s)).toEqual([]);
    writeToolboxOrder(s, ['b', 'a']);
    expect(readToolboxOrder(s)).toEqual(['b', 'a']);
    s.setItem('acto.toolboxOrder', '{"x":1}');
    expect(readToolboxOrder(s)).toEqual([]);
    s.setItem('acto.toolboxOrder', 'oops');
    expect(readToolboxOrder(s)).toEqual([]);
    expect(readToolboxOrder(null)).toEqual([]);
  });
  it('puts the named items first as saved, the rest after in their own order; unknown ids are ignored', () => {
    const items = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
    expect(inOrder(items, ['c', 'gone', 'a']).map((x) => x.id)).toEqual(['c', 'a', 'b', 'd']);
    expect(inOrder(items, []).map((x) => x.id)).toEqual(['a', 'b', 'c', 'd']);
  });
  it('moves an item before the one at the landing', () => {
    expect(moveItem(['a', 'b', 'c'], 0, 3)).toEqual(['b', 'c', 'a']);
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(moveItem(['a', 'b', 'c'], 1, 2)).toEqual(['a', 'b', 'c']);
  });
  const rects = [{ top: 0, bottom: 40 }, { top: 48, bottom: 88 }, { top: 96, bottom: 136 }];
  it('lands before the first item whose middle is below the pointer', () => {
    expect(landingY(rects, 10)).toBe(0);
    expect(landingY(rects, 70)).toBe(2);
    expect(landingY(rects, 200)).toBe(3);
  });
  it('slides the passed items by the held one plus the gap, and the slot to its landing', () => {
    // the first held over the end: the other two rise, the slot sinks to the last place
    expect([0, 1, 2].map((k) => shiftY(rects, 0, 3, k))).toEqual([96, -48, -48]);
    // the last held over the top: the others sink, the slot rises
    expect([0, 1, 2].map((k) => shiftY(rects, 2, 0, k))).toEqual([48, 48, -96]);
    expect([0, 1, 2].map((k) => shiftY(rects, 1, 2, k))).toEqual([0, 0, 0]);
  });
});
