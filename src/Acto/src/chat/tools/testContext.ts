import { vi } from 'vitest';
import type { StudioApi } from '../../api/client';
import type { Pick } from '../../board/selection';
import { fakeApi } from '../../board/testApi';
import { board } from '../../design/boardFixtures';
import { createBoardStore } from '../../design/boardStore';
import { createOutputStore } from '../../output/outputStore';
import { liveStub } from '../../test/liveStub';
import { memoryStorage } from '../../test/memoryStorage';
import { DEFAULT_SHOWN, type Shown } from '../../shell/shown';
import { revealFor } from '../../board/visible';
import { runTool } from '../runTool';
import type { ToolContext, ToolOutcome } from '../toolTypes';
import '../tools';

/** Tests only: a tool context over the fixture board, with the page's picks kept in a variable. */
export function setup(live: ReturnType<typeof liveStub> = liveStub()) {
  const output = createOutputStore(null, () => '00:00:00');
  const store = createBoardStore(output, null);
  store.load(board());
  const api = fakeApi();
  Object.assign(api, {
    startWorkflow: vi.fn().mockResolvedValue({ ok: true, value: null }),
    stopWorkflow: vi.fn().mockResolvedValue({ ok: true, value: null }),
  });
  let n = 0;
  let picked: Pick[] = [];
  let shown: Shown = DEFAULT_SHOWN;
  let revealed: string[] = [];
  const focus = vi.fn();
  const reveals = vi.fn();
  const ctx: ToolContext = {
    store, api: api as StudioApi, output, live,
    commands: {
      focus, setPicks: (p) => { picked = p; }, picks: () => picked, newWorkflowAt: () => ({ x: 700, y: 40 }),
      shown: () => shown,
      // as the page does: the Schemas mode turned off lets go of the picked schema and processor cards
      setShown: (next) => { shown = next; if (next.shownSchemas.length === 0) picked = picked.filter((p) => p.kind !== 'schema' && p.kind !== 'processor'); },
      // as the page does: the hidden rows an item needs are ticked, their names kept for takeRevealed
      reveal: (refs) => { reveals(refs); const r = revealFor(store.state(), [], shown, refs); shown = r.shown; revealed.push(...r.names); },
      takeRevealed: () => { const r = revealed; revealed = []; return r; },
    },
    processors: () => Object.values(store.state().processors), caches: () => [], session: memoryStorage(), newId: () => `n${++n}`,
  };
  return { ctx, live, api: api as unknown as Record<string, ReturnType<typeof vi.fn>>, store, output, focus, reveals };
}

export const call = (ctx: ToolContext, name: string, args: object = {}, answer?: string, pin?: string) =>
  runTool(ctx, { id: 'c', name, arguments: JSON.stringify(args) }, answer, pin);
export const done = (o: ToolOutcome) => { if (o.kind !== 'done') throw new Error('asked'); return o; };
