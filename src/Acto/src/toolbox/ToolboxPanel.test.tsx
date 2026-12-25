import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { WORKFLOW_H, WORKFLOW_W } from '../board/geometry';
import { board } from '../design/boardFixtures';
import type { Processor } from '../model/graph';
import { LiveStoreProvider } from '../live/LiveContext';
import { liveStub } from '../test/liveStub';
import { dropOnBoard, parseToolboxDrag } from './drag';
import { ToolboxPanel } from './ToolboxPanel';

const proc = (id: string): Processor => ({ id, name: `${id}-proc`, version: '1', description: null, sourceHash: '', instanceId: null } as unknown as Processor);

describe('ToolboxPanel', () => {
  it('lists Workflow and Cache create items and one step per processor with health and liveness', () => {
    const live = liveStub(); live.known([], { p1: true });
    render(<LiveStoreProvider value={live}><ToolboxPanel processors={[proc('p1'), proc('p2')]} /></LiveStoreProvider>);
    expect(screen.getByRole('heading', { name: 'Create - drop on the board' })).toBeInTheDocument();
    expect(screen.getAllByText(/drop on the board/)).toHaveLength(1);
    expect(screen.getByRole('button', { name: /Workflow/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Cache/ })).toBeEnabled();
    expect(screen.getByText('p1-proc')).toBeInTheDocument();
    expect(screen.getAllByTestId('health-dot').map((d) => d.getAttribute('data-health'))).toEqual(['healthy', 'undetermined']);
    expect(screen.queryByText('Caches')).toBeNull();
  });
  it('carries the item as application/acto JSON on dragStart', () => {
    render(<LiveStoreProvider value={liveStub()}><ToolboxPanel processors={[proc('p1')]} /></LiveStoreProvider>);
    const drag = (el: HTMLElement) => {
      const data: Record<string, string> = {};
      fireEvent.dragStart(el, { dataTransfer: { setData: (k: string, v: string) => { data[k] = v; }, effectAllowed: '' } });
      return parseToolboxDrag(data['application/acto']!);
    };
    expect(drag(screen.getByRole('button', { name: /Workflow/ }))).toEqual({ kind: 'workflow' });
    expect(drag(screen.getByRole('button', { name: /Cache/ }))).toEqual({ kind: 'cache' });
    expect(drag(screen.getByTestId('toolbox-step'))).toEqual({ kind: 'step', processorId: 'p1' });
  });
});

describe('ToolboxPanel Steps order [user, 2026-12-23]', () => {
  const mem = (init?: string[]): Storage => {
    const m = new Map<string, string>(init ? [['acto.toolboxOrder', JSON.stringify(init)]] : []);
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } } as unknown as Storage;
  };
  const names = () => screen.getAllByTestId('toolbox-step').map((el) => el.getAttribute('data-processor'));
  const ui = (storage: Storage) => render(<LiveStoreProvider value={liveStub()}><ToolboxPanel processors={[proc('p1'), proc('p2'), proc('p3')]} storage={storage} /></LiveStoreProvider>);
  const dt = () => ({ setData: () => {}, effectAllowed: '', dropEffect: '' });
  // each item 40 px tall with an 8 px gap, the list around them
  const lay = () => {
    screen.getAllByTestId('toolbox-step').forEach((el, i) => {
      el.getBoundingClientRect = () => ({ left: 0, right: 160, top: i * 48, bottom: i * 48 + 40, width: 160, height: 40, x: 0, y: i * 48, toJSON: () => ({}) });
    });
    screen.getByTestId('toolbox-steps').getBoundingClientRect = () => ({ left: 0, right: 160, top: 0, bottom: 136, width: 160, height: 136, x: 0, y: 0, toJSON: () => ({}) });
  };

  it('shows the saved order, a processor it does not name at the end', () => {
    ui(mem(['p3', 'p1']));
    expect(names()).toEqual(['p3', 'p1', 'p2']);
  });
  it('a step dropped on the list lands where it was let go, and the order is remembered', () => {
    const s = mem();
    ui(s);
    lay();
    const [first] = screen.getAllByTestId('toolbox-step');
    fireEvent.dragStart(first!, { dataTransfer: dt() });
    fireEvent.dragOver(screen.getByTestId('toolbox-steps'), { dataTransfer: dt(), clientX: 50, clientY: 130 });
    fireEvent.drop(screen.getByTestId('toolbox-steps'), { dataTransfer: dt(), clientX: 50, clientY: 130 });
    fireEvent.dragEnd(first!);
    expect(names()).toEqual(['p2', 'p3', 'p1']);
    expect(JSON.parse(s.getItem('acto.toolboxOrder')!)).toEqual(['p2', 'p3', 'p1']);
  });
  it('a drag that ends anywhere else (the board, a cancel) moves nothing', () => {
    const s = mem();
    ui(s);
    lay();
    const [first] = screen.getAllByTestId('toolbox-step');
    fireEvent.dragStart(first!, { dataTransfer: dt() });
    fireEvent.dragEnd(first!);
    expect(names()).toEqual(['p1', 'p2', 'p3']);
    expect(s.getItem('acto.toolboxOrder')).toBeNull();
  });
  it('Alt+Up / Alt+Down move the focused step and keep it focused', () => {
    ui(mem());
    const p2 = screen.getAllByTestId('toolbox-step')[1]!;
    p2.focus();
    fireEvent.keyDown(p2, { key: 'ArrowUp', altKey: true });
    expect(names()).toEqual(['p2', 'p1', 'p3']);
    expect(document.activeElement?.getAttribute('data-processor')).toBe('p2');
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown', altKey: true });
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown', altKey: true });
    expect(names()).toEqual(['p1', 'p3', 'p2']);
  });
});

describe('parseToolboxDrag', () => {
  it('reads the three items and nothing else', () => {
    expect(parseToolboxDrag('{"kind":"step","processorId":"p"}')).toEqual({ kind: 'step', processorId: 'p' });
    expect(parseToolboxDrag('{"kind":"step"}')).toBeNull();
    expect(parseToolboxDrag('{"kind":"cache-new"}')).toBeNull();
    expect(parseToolboxDrag('oops')).toBeNull();
  });
});

describe('dropOnBoard', () => {
  const ids = () => 'n1';
  it('a Workflow drop makes a triangle untitled (as Studio names it), centred on the drop point, version 1.0.0, no cron, no arrows', () => {
    const r = dropOnBoard(board(), { kind: 'workflow' }, { x: 500, y: 300 }, ids);
    if ('refused' in r) throw new Error(r.refused);
    expect(r.pick).toEqual({ kind: 'workflow', id: 'n1' });
    expect(r.state.workflows.n1).toMatchObject({
      name: 'untitled', version: '1.0.0', entryStepIds: [], cacheIds: [], updatedAt: null,
      at: { x: 500 - WORKFLOW_W / 2, y: 300 - WORKFLOW_H / 2 },
    });
  });
  it('a Cache drop makes cache; a step drop a step of that processor', () => {
    const c = dropOnBoard(board(), { kind: 'cache' }, { x: 0, y: 0 }, ids);
    if ('refused' in c) throw new Error(c.refused);
    expect(c.state.caches.n1).toMatchObject({ name: 'cache', version: '1.0.0' });
    const s = dropOnBoard(board(), { kind: 'step', processorId: 'p1' }, { x: 0, y: 0 }, ids);
    if ('refused' in s) throw new Error(s.refused);
    expect(s.state.steps.n1).toMatchObject({ processorId: 'p1', updatedAt: null });
    expect(s.pick).toEqual({ kind: 'step', id: 'n1' });
  });
  it('refuses a processor that is not listed', () => {
    expect(dropOnBoard(board(), { kind: 'step', processorId: 'gone' }, { x: 0, y: 0 }, ids)).toEqual({ refused: 'That processor is no longer listed' });
  });
});
