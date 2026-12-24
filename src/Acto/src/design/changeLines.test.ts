import { describe, expect, it } from 'vitest';
import type { BoardState } from './board';
import { board } from './boardFixtures';
import { changeLines } from './changeLines';
import { changedKeys } from './changes';
import { addStep, deleteCaches, moveItems, removeCacheItem, setCacheItem, setEntryCron } from './edits';

const b = board();
const short = (base: BoardState, cur: BoardState) =>
  changeLines(base, cur).map((l) => `${l.effect === 'layout' ? '[layout] ' : ''}${l.op} ${l.kind} ${l.name}${[...l.fields, ...l.layout].length ? ` — ${[...l.fields, ...l.layout].join(', ')}` : ''}`);

describe('changeLines', () => {
  it('nothing changed: no line', () => {
    expect(changeLines(b, b)).toEqual([]);
  });
  it('a moved step shows as moved; a renamed and moved one names both', () => {
    const moved = moveItems(b, [{ ref: { kind: 'step', id: 'expand' }, at: { x: 1, y: 1 } }]);
    expect(short(b, moved)).toEqual(['[layout] changed step expand — moved']);
    const both = { ...moved, steps: { ...moved.steps, expand: { ...moved.steps.expand!, name: 'expand-2' } } };
    expect(short(b, both)).toEqual(['changed step expand-2 — name, moved']);
    expect(changeLines(b, both)[0]).toMatchObject({ effect: 'workflow', fields: ['name'], layout: ['moved'] });
  });
  it('a new step, an entry cron and a deleted cache, in kind order, with the count of changedKeys', () => {
    let cur = addStep(b, b.processors.p1!, { x: 9, y: 9 }, 'new1');
    cur = setEntryCron(cur, 'daily', 'fetch', '0 * * * * *');
    cur = deleteCaches(cur, ['c1']);
    const lines = short(b, cur);
    expect(lines).toEqual([
      'changed workflow daily — entry cron, caches',
      `new step ${cur.steps.new1!.name}`,
      'deleted cache c1',
    ]);
    expect(lines.length).toBe(changedKeys(b, cur).size);
  });
  it('a cache with only item edits says how many were set and removed', () => {
    let cur = (setCacheItem(b, 'c1', 'k1', 'v') as { state: BoardState }).state;
    cur = (setCacheItem(cur, 'c1', 'k2', 'v') as { state: BoardState }).state;
    cur = removeCacheItem(cur, 'c1', 'old', true);
    expect(short(b, cur)).toEqual(['changed cache c1 — 2 items set, 1 item removed']);
  });
  it('an assignment payload names its step and the workflows that link it', () => {
    const cur = { ...b, assignments: { ...b.assignments, 'a-daily-fetch': { ...b.assignments['a-daily-fetch']!, payload: '{"x":1}' } } };
    const [l] = changeLines(b, cur);
    expect(l).toMatchObject({ op: 'changed', kind: 'assignment', stepId: 'fetch', workflowIds: ['daily'], fields: ['payload'] });
  });
  it('workflow changes come before layout-only ones; a moved processor and moved cache line ends are layout only', () => {
    let cur = moveItems(b, [{ ref: { kind: 'step', id: 'lonely' }, at: { x: 5, y: 5 } }, { ref: { kind: 'processor', id: 'p1' }, at: { x: 7, y: 7 } }]);
    cur = { ...cur, workflows: { ...cur.workflows, daily: { ...cur.workflows.daily!, cachePoints: { c1: { from: 3, to: 1 } } } } };
    cur = setEntryCron(cur, 'hourly', 'fetch', '0 * * * * *');
    expect(short(b, cur)).toEqual([
      'changed workflow hourly — entry cron',
      '[layout] changed workflow daily — moved cache line ends',
      '[layout] changed step lonely — moved',
      '[layout] changed processor proc — moved',
    ]);
  });
  it('a trailing space typed into a cron is no change', () => {
    const base = setEntryCron(b, 'daily', 'fetch', '0 * * * * *');
    const cur = { ...base, workflows: { ...base.workflows, daily: { ...base.workflows.daily!, entryCrons: { fetch: '0 * * * * * ' } } } };
    expect(changeLines(base, cur)).toEqual([]);
  });
});
