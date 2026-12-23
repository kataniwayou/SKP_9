import { describe, expect, it } from 'vitest';
import { Position } from '@xyflow/react';
import { deepEqual } from './board';
import { board } from './boardFixtures';
import { rotateItems } from './edits';
import { diagramSvg } from './diagramSvg';
import { nextTurn, triangleEnds, turnOf, turnSide } from '../board/turn';
import { cachePath, wirePath } from '../board/wirePath';

const parse = (svg: string) => new DOMParser().parseFromString(svg, 'image/svg+xml');
const start = (d: string) => d.match(/^M ([-\d.]+) ([-\d.]+)/)!.slice(1).map(Number);
const end = (d: string) => d.trim().split(/[ ,]+/).slice(-2).map(Number);

describe('turn', () => {
  it('reads only quarter turns and goes round clockwise', () => {
    expect([turnOf(null), turnOf(45), turnOf(90), turnOf('90')]).toEqual([0, 0, 90, 0]);
    expect([nextTurn(undefined), nextTurn(90), nextTurn(180), nextTurn(270)]).toEqual([90, 180, 270, 0]);
    expect([0, 90, 180, 270].map((t) => turnSide(Position.Right, t as 0))).toEqual([Position.Right, Position.Bottom, Position.Left, Position.Top]);
    expect(turnSide(Position.Top, 90)).toBe(Position.Right);
  });
  it('puts the triangle tip on the turned side, the back opposite', () => {
    const e = triangleEnds(90);
    expect(e.tip).toBe(Position.Bottom);
    expect(e.back).toBe(Position.Top);
    expect(e.tipAt.y).toBeGreaterThan(e.backAt.y);
    expect(e.tipAt.x).toBeCloseTo(e.backAt.x);
  });
});

describe('rotateItems', () => {
  it('turns each picked step, workflow and cache a quarter turn; a full circle is the board as loaded', () => {
    const b = board();
    const refs = [{ kind: 'step', id: 'fetch' }, { kind: 'workflow', id: 'daily' }, { kind: 'cache', id: 'c1' }] as const;
    const once = rotateItems(b, refs);
    expect([once.steps.fetch!.rotation, once.workflows.daily!.rotation, once.caches.c1!.rotation]).toEqual([90, 90, 90]);
    expect(once.steps.expand).toBe(b.steps.expand);
    let r = once;
    for (let i = 0; i < 3; i++) r = rotateItems(r, refs);
    expect('rotation' in r.steps.fetch!).toBe(false);
    expect(deepEqual(r, b)).toBe(true);
  });
  it('clears the bends of lines on a turned item and keeps the others', () => {
    const b = board();
    b.steps.fetch!.bends = { expand: { x: 3, y: 4 } };
    b.workflows.daily!.cacheBends = { c1: { x: 1, y: 2 } };
    expect(rotateItems(b, [{ kind: 'step', id: 'expand' }]).steps.fetch!.bends).toEqual({});
    expect(rotateItems(b, [{ kind: 'cache', id: 'c1' }]).workflows.daily!.cacheBends).toEqual({});
    expect(rotateItems(b, [{ kind: 'workflow', id: 'daily' }]).workflows.daily!.cacheBends).toEqual({});
    expect(rotateItems(b, [{ kind: 'workflow', id: 'hourly' }]).steps.fetch!.bends).toEqual({ expand: { x: 3, y: 4 } });
  });
  it('leaves the board alone for refs that are not there', () => {
    const b = board();
    expect(rotateItems(b, [{ kind: 'step', id: 'nope' }])).toBe(b);
  });
});

describe('turned lines', () => {
  it('an unturned wire is unchanged by the default sides', () => {
    const a = { x: 0, y: 0 }, z = { x: 300, y: 80 };
    expect(wirePath(a, z, null, { from: { x: 1, y: 0 }, to: { x: -1, y: 0 } }).d).toBe(wirePath(a, z).d);
    expect(cachePath(a, z, null, { from: { x: -1, y: 0 }, to: { x: 0, y: -1 } }).d).toBe(cachePath(a, z).d);
  });
  it('a wire into a top side ends above it and comes in downward', () => {
    const d = wirePath({ x: 0, y: 0 }, { x: 200, y: 200 }, null, { from: { x: 0, y: 1 }, to: { x: 0, y: -1 } }).d;
    const n = d.match(/[-\d.]+/g)!.map(Number);
    // out straight down, last control point straight above the end
    expect(n[2]).toBe(0);
    expect(n[3]).toBeGreaterThan(0);
    expect(end(d)).toEqual([200, 191]);
    expect(n[n.length - 4]).toBe(200);
    expect(n[n.length - 3]).toBeLessThan(191);
  });
});

describe('diagramSvg with turns', () => {
  const plain = parse(diagramSvg(board(), 'daily'));
  it('turns the triangle and moves the lines to the turned sides', () => {
    const b = rotateItems(board(), [{ kind: 'workflow', id: 'daily' }, { kind: 'step', id: 'expand' }, { kind: 'cache', id: 'c1' }]);
    const doc = parse(diagramSvg(b, 'daily'));
    expect(doc.querySelector('parsererror')).toBeNull();
    const pts = (d: Document) => d.querySelector('polygon')!.getAttribute('points');
    expect(pts(doc)).not.toBe(pts(plain));
    // tip down: the entry arrow leaves below the triangle's centre, straight down
    const entry = doc.querySelector('path[data-part="entry"]')!.getAttribute('d')!;
    const [ex, ey] = start(entry);
    const ys = pts(doc)!.split(' ').map((p) => Number(p.split(',')[1]));
    expect(ey).toBeCloseTo(Math.max(...ys), 0);
    expect(entry).toContain(` ${ex} `);
    // the wire into the turned step comes in from above (its in is on top)
    const wire = doc.querySelector('path[data-part="wire"]')!.getAttribute('d')!;
    expect(wire).not.toBe(plain.querySelector('path[data-part="wire"]')!.getAttribute('d'));
    // the cache line changed too
    expect(doc.querySelector('path[data-part="cache"]')!.getAttribute('d')).not.toBe(plain.querySelector('path[data-part="cache"]')!.getAttribute('d'));
  });
  it('draws an unturned board exactly as before', () => {
    const full = rotateItems(rotateItems(rotateItems(rotateItems(board(), [{ kind: 'step', id: 'fetch' }]), [{ kind: 'step', id: 'fetch' }]), [{ kind: 'step', id: 'fetch' }]), [{ kind: 'step', id: 'fetch' }]);
    expect(diagramSvg(full, 'daily')).toBe(diagramSvg(board(), 'daily'));
  });
});
