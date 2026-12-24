import { describe, expect, it, vi } from 'vitest';
import type { LiveStatus } from '../api/liveStatus';
import type { Pick } from './picks';
import { toolbarFor, type ToolbarDeps } from './Toolbar';

const tri: Pick = { kind: 'workflow', id: 'w1' };
function deps(over: Partial<ToolbarDeps> = {}): ToolbarDeps {
  return {
    picks: [tri], run: () => 'stopped' as LiveStatus, saved: () => true, pending: () => null,
    start: vi.fn(), stop: vi.fn(), copy: vi.fn(), remove: vi.fn(),
    restore: vi.fn(), removeGhosts: vi.fn(),
    held: () => true, question: () => null, askRemove: vi.fn(), removeNow: vi.fn(), cancelRemove: vi.fn(),
    schemaState: (id: string) => (id === 'o' ? 'orphan' : id === 'h' ? 'held' : 'wired'),
    ...over,
  };
}
const labels = (p: Pick, d: ToolbarDeps) => toolbarFor(p, d)?.map((i) => i.label) ?? null;

describe('toolbarFor', () => {
  it('shows exactly the buttons per kind', () => {
    const d = deps();
    expect(labels(tri, d)).toEqual(['▶ Start', 'Copy', 'Delete', 'Remove']);
    expect(labels({ kind: 'step', id: 's' }, d)).toEqual(['Copy', 'Delete', 'Remove']);
    expect(labels({ kind: 'cache', id: 'c' }, d)).toEqual(['Copy', 'Delete', 'Remove']);
    expect(labels({ kind: 'wire', from: 'a', to: 'b' }, d)).toEqual(['Delete', 'Remove']);
    expect(labels({ kind: 'entry', workflowId: 'w1', stepId: 's' }, d)).toEqual(['Delete', 'Remove']);
    expect(labels({ kind: 'cacheLink', workflowId: 'w1', cacheId: 'c' }, d)).toEqual(['Delete', 'Remove']);
  });
  it('has no Save button anywhere: Save is board-wide', () => {
    for (const p of [tri, { kind: 'step', id: 's' } as Pick]) expect(labels(p, deps())).not.toContain('Save');
  });
  it('a triangle shows its toolbar only while it is picked', () => {
    expect(toolbarFor(tri, deps({ picks: [] }))).toBeNull();
    expect(toolbarFor(tri, deps({ picks: [{ kind: 'step', id: 's' }] }))).toBeNull();
  });
  it('Stop for a running workflow, Start disabled while the run state is not known', () => {
    expect(labels(tri, deps({ run: () => 'running' }))).toEqual(['■ Stop', 'Copy', 'Delete', 'Remove']);
    expect(toolbarFor(tri, deps({ run: () => 'checking' }))![0]).toMatchObject({ label: '▶ Start', disabled: true });
  });
  it('Start is disabled for a workflow that was never saved [user, 2026-11-23 rev 2]', () => {
    expect(toolbarFor(tri, deps({ saved: () => false }))![0]).toMatchObject({ label: '▶ Start', disabled: true });
    expect(toolbarFor(tri, deps())![0]).toMatchObject({ label: '▶ Start', disabled: false });
  });
  it('the buttons call their actions', () => {
    const d = deps();
    toolbarFor(tri, d)![0]!.onClick(); expect(d.start).toHaveBeenCalledWith('w1');
    toolbarFor(tri, d)![1]!.onClick(); expect(d.copy).toHaveBeenCalledWith({ kind: 'workflow', id: 'w1' });
    toolbarFor(tri, d)![2]!.onClick(); expect(d.remove).toHaveBeenCalledWith(tri); // a ghost, like a step's [user, 2026-11-23]
    const step: Pick = { kind: 'step', id: 's' };
    toolbarFor(step, d)![0]!.onClick(); expect(d.copy).toHaveBeenCalledWith({ kind: 'step', id: 's' });
    toolbarFor({ kind: 'cache', id: 'c' }, d)![0]!.onClick(); expect(d.copy).toHaveBeenCalledWith({ kind: 'cache', id: 'c' });
    toolbarFor(step, d)![1]!.onClick(); expect(d.remove).toHaveBeenCalledWith(step);
    toolbarFor(tri, deps({ run: () => 'running', stop: d.stop }))![0]!.onClick(); expect(d.stop).toHaveBeenCalledWith('w1');
  });
  it('a ghost has Restore · Dismiss (was Remove [user, 2026-12-17]), each acting on its key', () => {
    const d = deps();
    const g: Pick = { kind: 'ghost', key: 'step:s' };
    expect(labels(g, d)).toEqual(['Restore', 'Dismiss']);
    toolbarFor(g, d)![0]!.onClick(); expect(d.restore).toHaveBeenCalledWith(['step:s']);
    toolbarFor(g, d)![1]!.onClick(); expect(d.removeGhosts).toHaveBeenCalledWith(['step:s']);
  });
  it("an orphan's toolbar is Delete; a held schema, a wired schema and a processor have none", () => {
    const d = deps();
    expect(labels({ kind: 'schema', id: 'o' }, d)).toEqual(['Delete', 'Remove']);
    expect(labels({ kind: 'schema', id: 'h' }, d)).toBeNull();
    expect(labels({ kind: 'schema', id: 'w' }, d)).toBeNull();
    expect(labels({ kind: 'processor', id: 'p' }, d)).toBeNull();
  });
  it('a pending Start is a disabled busy Starting… item; a pending Stop a Stopping… one', () => {
    expect(toolbarFor(tri, deps({ pending: () => 'start' }))![0]).toMatchObject({ label: 'Starting…', tone: 'go', disabled: true, busy: true });
    expect(toolbarFor(tri, deps({ run: () => 'running', pending: () => 'stop' }))![0]).toMatchObject({ label: 'Stopping…', tone: 'stop', disabled: true, busy: true });
  });

  describe('Remove [user, 2026-12-17]: in one stage, asked once on the toolbar', () => {
    const step: Pick = { kind: 'step', id: 's' };
    it('is always shown, greyed "Not saved yet" until BaseAPI holds it [user, 2026-12-24]', () => {
      const d = deps({ held: () => false });
      expect(labels(step, d)).toEqual(['Copy', 'Delete', 'Remove']);
      expect(labels(tri, d)).toEqual(['▶ Start', 'Copy', 'Delete', 'Remove']);
      for (const p of [step, tri, { kind: 'wire', from: 'a', to: 'b' } as Pick, { kind: 'entry', workflowId: 'w1', stepId: 's' } as Pick, { kind: 'cacheLink', workflowId: 'w1', cacheId: 'c' } as Pick]) {
        expect(toolbarFor(p, d)!.find((i) => i.label === 'Remove')).toMatchObject({ disabled: true, title: 'Not saved yet' });
      }
    });
    it('asks first: the click shows the question with Remove · Cancel', () => {
      const d = deps();
      toolbarFor(step, d)!.find((i) => i.label === 'Remove')!.onClick();
      expect(d.askRemove).toHaveBeenCalledWith(step);
      expect(d.removeNow).not.toHaveBeenCalled();
      const asking = toolbarFor(step, deps({ question: () => 'Remove step s from BaseAPI now? This cannot be undone.' }))!;
      expect(asking.map((i) => i.label)).toEqual(['Remove step s from BaseAPI now? This cannot be undone.', 'Remove', 'Cancel']);
      expect(asking[0]!.note).toBe(true);
      expect(asking[1]!.tone).toBe('danger');
    });
    it('the confirm removes; Cancel takes the question away', () => {
      const d = deps({ question: () => 'q' });
      toolbarFor(step, d)![1]!.onClick(); expect(d.removeNow).toHaveBeenCalledWith(step);
      toolbarFor(step, d)![2]!.onClick(); expect(d.cancelRemove).toHaveBeenCalled();
    });
    it('is disabled on a workflow that is not stopped: stop it first', () => {
      for (const run of ['running', 'checking'] as LiveStatus[]) {
        expect(toolbarFor(tri, deps({ run: () => run }))!.find((i) => i.label === 'Remove')).toMatchObject({ disabled: true, title: 'Stop the workflow first' });
      }
      expect(toolbarFor(tri, deps())!.find((i) => i.label === 'Remove')).toMatchObject({ disabled: false });
    });
  });
});
