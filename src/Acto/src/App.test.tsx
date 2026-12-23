import { act, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { ActoApi } from './api/client';
import { boardApi, boardLists, fakeApi } from './board/testApi';
import { processorDto, schemaDto, stepDto, workflowDto } from './api/fixtures';
import { liveStub } from './test/liveStub';
import { memoryStorage } from './test/memoryStorage';

const view = () => memoryStorage({ 'acto.view': JSON.stringify({ x: 0, y: 0, zoom: 1, selection: null }) });
function renderApp(api: ActoApi = boardApi(), o: { storage?: Storage; session?: Storage; live?: ReturnType<typeof liveStub> } = {}) {
  return render(<App api={api} live={o.live ?? liveStub()} storage={o.storage ?? view()} session={o.session ?? memoryStorage()} />);
}
const inspector = () => within(document.querySelector('[data-panel="inspector"]') as HTMLElement);
const card = (name: string) => screen.getByText(name, { selector: '.sn' });
const triangle = (name: string) => screen.getByText(name, { selector: '.tri-nm' });
const saveButton = () => screen.getByRole('button', { name: /^Push/ });
const inToolbar = () => within(document.querySelector('.toolbar') as HTMLElement);
const toolbarLabels = () => [...document.querySelectorAll('.toolbar button')].map((b) => b.textContent);
const loaded = () => screen.findByText('Board loaded: 2 workflows');
const showButton = () => screen.getByRole('button', { name: /^Show/ });

// real steps: ghost step cards are not counted
const steps = () => document.querySelectorAll('.react-flow__node-step:not(.ghost)').length;
const ghost = (key: string) => screen.queryByTestId(`rf__node-ghost:${key}`);

describe('App', () => {
  it('loads the board from BaseAPI\'s lists: triangles, steps, the cache, and the processors in the toolbox', async () => {
    renderApp();
    expect(await loaded()).toBeInTheDocument();
    expect(document.querySelector('.topbar .brand')).toHaveTextContent(/^Acto$/);
    expect(await screen.findByTestId('rf__node-wf:daily')).toBeInTheDocument();
    expect(screen.getByTestId('rf__node-wf:hourly')).toBeInTheDocument();
    expect(steps()).toBe(3);
    expect(screen.getByTestId('rf__node-ca:c1')).toBeInTheDocument();
    expect(screen.getByTestId('toolbox-step')).toHaveTextContent('proc');
    expect(screen.getByText('Board: 2 workflows, 0 running')).toBeInTheDocument();
  });

  it('a failed load goes to Output and leaves an empty board, not the wait line', async () => {
    const api = fakeApi();
    (api.listWorkflows as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: false, error: { kind: 'http', status: 503, detail: 'unavailable' } });
    renderApp(api);
    expect(await screen.findByText('Could not load the board — 503: unavailable. Fix: reload the page once BaseAPI answers (yours: the chat cannot do this)')).toBeInTheDocument();
    expect(screen.queryByText(/Board loaded/)).toBeNull();
    expect(screen.queryByText('Loading the board…')).toBeNull();
  });

  it('places an item without a location instead of stacking it at the origin', async () => {
    const api = boardApi();
    const steps0 = (await api.listSteps()) as { ok: true; value: object[] };
    (api.listSteps as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: [...steps0.value, { ...steps0.value[2], id: 'nowhere', name: 'nowhere', boardX: null, boardY: null }] });
    renderApp(api);
    await loaded();
    const el = (await screen.findByTestId('rf__node-st:nowhere')) as HTMLElement;
    expect(el.style.transform).not.toMatch(/translate\(0px,\s*0px\)/);
    // the placed location is unsaved: the next Save writes it; it is no undo step
    expect(saveButton()).toHaveAccessibleName('Push · 1');
    expect(within(el).getByLabelText('unsaved')).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    expect(saveButton()).toHaveAccessibleName('Push · 1');
  });

  describe('unsaved marks', () => {
    const marked = () => [...document.querySelectorAll('.react-flow__node')].filter((n) => n.querySelector('[aria-label="unsaved"]')).map((n) => n.getAttribute('data-id'));
    it('a clean board shows none; an edited step shows its mark', async () => {
      renderApp();
      await loaded();
      expect(marked()).toEqual([]);
      fireEvent.click(card('expand'));
      fireEvent.change(await inspector().findByDisplayValue('expand'), { target: { value: 'expand-2' } });
      await waitFor(() => expect(marked()).toEqual(['st:expand']));
      expect(screen.getByTitle('unsaved')).toBeInTheDocument();
    });
    it('a payload edit marks the workflow it belongs to', async () => {
      renderApp();
      await loaded();
      fireEvent.click(triangle('daily'));
      fireEvent.click(card('fetch-orders'));
      fireEvent.click(await inspector().findByRole('tab', { name: 'daily' }));
      const area = inspector().getByLabelText('Payload');
      fireEvent.change(area, { target: { value: '{"k":1}' } });
      await waitFor(() => expect(marked()).toEqual(['wf:daily']));
    });
  });

  describe('Save button', () => {
    it('reads Save and is disabled with nothing changed; Save · N after an edit; disabled while saving', async () => {
      let finish: (v: unknown) => void = () => {};
      const api = boardApi();
      (api.applyModel as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => new Promise((res) => { finish = res; }));
      renderApp(api);
      await loaded();
      expect(saveButton()).toHaveAccessibleName('Push');
      expect(saveButton()).toBeDisabled();
      fireEvent.click(card('lonely'));
      await waitFor(() => expect(toolbarLabels()).toEqual(['Copy', 'Rotate', 'Delete', 'Remove']));
      fireEvent.click(inToolbar().getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(saveButton()).toHaveAccessibleName('Push · 1'));
      expect(saveButton()).toBeEnabled();
      fireEvent.click(saveButton());
      await waitFor(() => expect(saveButton()).toHaveAccessibleName('Pushing…'));
      expect(saveButton()).toBeDisabled();
      expect(api.applyModel).toHaveBeenCalledWith([expect.objectContaining({ op: 'delete', table: 'steps', id: 'lonely' })]);
      await act(async () => { finish({ ok: true, value: { applied: true, results: [], made: {} } }); });
      expect(await screen.findByText('Pushed 1 change')).toBeInTheDocument();
    });

    it('a refused Save outlines the item BaseAPI named', async () => {
      const api = boardApi();
      (api.applyModel as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: { applied: false, results: [{ ok: false, table: 'steps', id: 'expand', status: 409, problem: { code: 'stale' } }] } });
      renderApp(api);
      await loaded();
      fireEvent.click(card('expand'));
      fireEvent.change(await inspector().findByDisplayValue('expand'), { target: { value: 'expand-2' } });
      fireEvent.click(saveButton());
      // Output names the step by id, for the chat, and offers Ask chat on the red line [user, 2026-12-01]
      await waitFor(() => expect(document.querySelector('.log')!.textContent).toMatch(/Push refused · step expand-2 \S+ \[id expand\] — changed elsewhere since the board read it\. Fix: take the stored version/));
      expect(within(document.querySelector('.log') as HTMLElement).getAllByRole('button', { name: 'Ask chat' }).length).toBeGreaterThan(0);
      await waitFor(() => expect(card('expand-2').closest('.node')).toHaveClass('failed'));
      fireEvent.click(screen.getByRole('button', { name: 'Take stored' }));
      await waitFor(() => expect(card('expand').closest('.node')).not.toHaveClass('failed'));
      expect(screen.queryByRole('button', { name: /Take stored/ })).toBeNull();
    });
  });

  describe('toolbars', () => {
    it('a step has Copy · Delete; Delete takes it away as one undo step', async () => {
      renderApp();
      await loaded();
      fireEvent.click(card('expand'));
      await waitFor(() => expect(toolbarLabels()).toEqual(['Copy', 'Rotate', 'Delete', 'Remove']));
      fireEvent.click(inToolbar().getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(steps()).toBe(2));
      expect(document.querySelector('[data-id="wire:fetch:expand"]')).toBeNull();
      fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
      await waitFor(() => expect(steps()).toBe(3));
      fireEvent.keyDown(document.body, { key: 'y', ctrlKey: true });
      await waitFor(() => expect(steps()).toBe(2));
    });

    it('a cache has Copy · Delete; a triangle Start · Copy · Delete', async () => {
      renderApp();
      await loaded();
      fireEvent.click(screen.getByText('c1', { selector: '.cache-nm' }));
      await waitFor(() => expect(toolbarLabels()).toEqual(['Copy', 'Rotate', 'Delete', 'Remove']));
      fireEvent.click(triangle('daily'));
      await waitFor(() => expect(toolbarLabels()).toEqual(['▶ Start', 'Copy', 'Rotate', 'Delete', 'Remove']));
    });

    it('a triangle Delete makes it a ghost: nothing is sent, Save counts it, Undo brings it back [user, 2026-11-23]', async () => {
      const api = boardApi();
      const live = liveStub();
      renderApp(api, { live });
      await loaded();
      act(() => live.known([]));
      fireEvent.click(triangle('hourly'));
      await waitFor(() => expect(toolbarLabels()).toContain('Delete'));
      fireEvent.click(inToolbar().getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(ghost('workflow:hourly')).not.toBeNull());
      expect(screen.queryByTestId('rf__node-wf:hourly')).toBeNull();
      expect(api.applyModel).not.toHaveBeenCalled();
      expect(api.validateModel).not.toHaveBeenCalled();
      expect(saveButton()).not.toHaveTextContent(/^Push$/);
      expect(steps()).toBe(3);
      fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
      await waitFor(() => expect(screen.getByTestId('rf__node-wf:hourly')).toBeInTheDocument());
    });

    it('a running triangle is never deleted: Output says so and nothing changes [user, 2026-11-23]', async () => {
      const live = liveStub();
      renderApp(boardApi(), { live });
      await loaded();
      act(() => live.known(['hourly']));
      fireEvent.click(triangle('hourly'));
      await waitFor(() => expect(toolbarLabels()).toContain('Delete'));
      fireEvent.click(inToolbar().getByRole('button', { name: 'Delete' }));
      expect(await screen.findByText('hourly is running — stop it first')).toBeInTheDocument();
      expect(screen.getByTestId('rf__node-wf:hourly')).toBeInTheDocument();
      expect(saveButton()).toHaveAccessibleName('Push');
    });
  });

  describe('the draft lives in localStorage [user, 2026-11-23]', () => {
    it('an unsaved delete and its ghost survive a reload with the same storage, even with a new tab session', async () => {
      const storage = view();
      const first = renderApp(boardApi(), { storage });
      await loaded();
      fireEvent.click(card('lonely'));
      await waitFor(() => expect(toolbarLabels()).toEqual(['Copy', 'Rotate', 'Delete', 'Remove']));
      fireEvent.click(inToolbar().getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(ghost('step:lonely')).not.toBeNull());
      first.unmount();
      renderApp(boardApi(), { storage, session: memoryStorage() });
      await loaded();
      await waitFor(() => expect(ghost('step:lonely')).not.toBeNull());
      expect(screen.queryByTestId('rf__node-st:lonely')).toBeNull();
      expect(saveButton()).toHaveAccessibleName('Push · 1');
    });
  });

  describe('picks and the selection bar', () => {
    it('Ctrl+click a step and a cache: the bar offers Copy and Delete, and Delete takes both', async () => {
      renderApp();
      await loaded();
      fireEvent.click(card('lonely'));
      fireEvent.click(screen.getByText('c1', { selector: '.cache-nm' }), { ctrlKey: true });
      const bar = await screen.findByRole('toolbar', { name: 'selection actions' });
      expect(within(bar).getByText('2 SELECTED')).toBeInTheDocument();
      expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(['Copy', 'Rotate', 'Delete', 'Remove']);
      fireEvent.click(within(bar).getByText('Delete'));
      await waitFor(() => expect(steps()).toBe(2));
      expect(screen.queryByTestId('rf__node-ca:c1')).toBeNull();
      expect(saveButton()).toHaveAccessibleName('Push · 3'); // the step, the cache and daily's cache line
    });

    it('Esc clears the picks (D1)', async () => {
      renderApp();
      await loaded();
      fireEvent.click(card('expand'));
      expect(await inspector().findByDisplayValue('expand')).toBeInTheDocument();
      fireEvent.keyDown(document.body, { key: 'Escape' });
      expect(await inspector().findByText('Board: 2 workflows, 0 running')).toBeInTheDocument();
      expect(document.querySelector('.toolbar')).toBeNull();
    });

    it('restores a saved selection', async () => {
      const storage = memoryStorage({ 'acto.view': JSON.stringify({ x: 0, y: 0, zoom: 1, selection: { workflows: [], picks: [{ kind: 'step', id: 'expand' }] } }) });
      renderApp(boardApi(), { storage });
      expect(await inspector().findByDisplayValue('expand')).toBeInTheDocument();
    });
  });

  describe('ghosts', () => {
    it('a deleted step is a ghost; picked, its toolbar Restores it as one edit and the Save count goes back to 0', async () => {
      renderApp();
      await loaded();
      fireEvent.click(card('lonely'));
      await waitFor(() => expect(toolbarLabels()).toEqual(['Copy', 'Rotate', 'Delete', 'Remove']));
      fireEvent.click(inToolbar().getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(ghost('step:lonely')).not.toBeNull());
      expect(saveButton()).toHaveAccessibleName('Push · 1');
      fireEvent.click(ghost('step:lonely')!);
      await waitFor(() => expect(toolbarLabels()).toEqual(['Restore', 'Dismiss']));
      fireEvent.click(inToolbar().getByRole('button', { name: 'Restore' }));
      await waitFor(() => expect(screen.getByTestId('rf__node-st:lonely')).toBeInTheDocument());
      expect(ghost('step:lonely')).toBeNull();
      expect(saveButton()).toHaveAccessibleName('Push');
      // the restored ghost left the selection with the ghost
      expect(document.querySelector('.toolbar')).toBeNull();
      // one undo step: undo takes the step away again
      fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
      await waitFor(() => expect(ghost('step:lonely')).not.toBeNull());
    });

    it('Remove drops the ghost; Undo does not bring the ghost back, but Undo of the delete brings the step', async () => {
      renderApp();
      await loaded();
      fireEvent.click(card('lonely'));
      await waitFor(() => expect(toolbarLabels()).toEqual(['Copy', 'Rotate', 'Delete', 'Remove']));
      fireEvent.click(inToolbar().getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(ghost('step:lonely')).not.toBeNull());
      fireEvent.click(ghost('step:lonely')!);
      await waitFor(() => expect(toolbarLabels()).toEqual(['Restore', 'Dismiss']));
      fireEvent.click(inToolbar().getByRole('button', { name: 'Dismiss' }));
      await waitFor(() => expect(ghost('step:lonely')).toBeNull());
      expect(document.querySelector('.toolbar')).toBeNull();
      expect(saveButton()).toHaveAccessibleName('Push · 1');
      fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
      await waitFor(() => expect(screen.getByTestId('rf__node-st:lonely')).toBeInTheDocument());
      expect(ghost('step:lonely')).toBeNull();
      expect(saveButton()).toHaveAccessibleName('Push');
    });

    it('a ghost wire whose step is gone is refused with "restore <name> first"', async () => {
      renderApp();
      await loaded();
      fireEvent.click(card('expand'));
      await waitFor(() => expect(toolbarLabels()).toEqual(['Copy', 'Rotate', 'Delete', 'Remove']));
      fireEvent.click(inToolbar().getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(ghost('step:expand')).not.toBeNull());
      const wire = document.querySelector('[data-id="ghost:wire:fetch:expand"]') as HTMLElement;
      expect(wire).not.toBeNull();
      fireEvent.click(wire);
      await waitFor(() => expect(toolbarLabels()).toEqual(['Restore', 'Dismiss']));
      fireEvent.click(inToolbar().getByRole('button', { name: 'Restore' }));
      expect(await screen.findByText('restore expand first')).toBeInTheDocument();
      expect(document.querySelector('[data-id="wire:fetch:expand"]')).toBeNull();
    });

    it('two ghosts: the bar offers Restore and Remove; Restore puts both back', async () => {
      renderApp();
      await loaded();
      fireEvent.click(card('lonely'));
      fireEvent.click(screen.getByText('c1', { selector: '.cache-nm' }), { ctrlKey: true });
      const bar = await screen.findByRole('toolbar', { name: 'selection actions' });
      fireEvent.click(within(bar).getByText('Delete'));
      await waitFor(() => expect(ghost('cache:c1')).not.toBeNull());
      fireEvent.click(ghost('step:lonely')!);
      fireEvent.click(ghost('cache:c1')!, { ctrlKey: true });
      const bar2 = await screen.findByRole('toolbar', { name: 'selection actions' });
      expect(within(bar2).getAllByRole('button').map((b) => b.textContent)).toEqual(['Restore', 'Dismiss']);
      fireEvent.click(within(bar2).getByText('Restore'));
      await waitFor(() => expect(screen.getByTestId('rf__node-st:lonely')).toBeInTheDocument());
      expect(screen.getByTestId('rf__node-ca:c1')).toBeInTheDocument();
      expect(screen.queryByRole('toolbar', { name: 'selection actions' })).toBeNull();
    });
  });

  describe('several triangles', () => {
    const pickBoth = async () => {
      fireEvent.click(triangle('daily'));
      fireEvent.click(triangle('hourly'), { ctrlKey: true });
      return screen.findByRole('toolbar', { name: 'selection actions' });
    };
    it("a step's key label keeps both workflows picked, adds its step and opens that workflow's assignment [user, 2026-12-13]", async () => {
      renderApp();
      await loaded();
      fireEvent.click(card('expand'));
      await pickBoth();
      fireEvent.click(screen.getByRole('button', { name: 'Open assignment ◆ 0 keys · hourly' }));
      expect(await inspector().findByText('assignment · belongs to hourly')).toBeInTheDocument();
      // both workflows still picked (both labels stay, both assignment tabs), expand replaced by fetch
      expect(screen.getByRole('button', { name: 'Open assignment ◆ 0 keys · daily' })).toBeInTheDocument();
      expect([...document.querySelectorAll('.ins-subtab')].map((t) => t.textContent)).toEqual(['daily', 'hourly']);
      expect(inspector().queryByDisplayValue('expand')).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Open assignment ◆ 0 keys · daily' }));
      expect(await inspector().findByText('assignment · belongs to daily')).toBeInTheDocument();
    });
    it('the bar offers Start · Stop · Delete; Start and Stop act on each', async () => {
      const api = boardApi();
      const answer = { ok: true, value: null };
      Object.assign(api, { startWorkflow: vi.fn().mockResolvedValue(answer), stopWorkflow: vi.fn().mockResolvedValue(answer) });
      const live = liveStub();
      renderApp(api, { live });
      await loaded();
      act(() => live.known([]));
      const bar = await pickBoth();
      expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(['▶ Start', '■ Stop', 'Copy', 'Rotate', 'Delete', 'Remove']);
      fireEvent.click(within(bar).getByText('▶ Start'));
      await waitFor(() => expect(api.startWorkflow).toHaveBeenCalledTimes(2));
      expect(api.startWorkflow).toHaveBeenCalledWith('daily');
      expect(api.startWorkflow).toHaveBeenCalledWith('hourly');
      // until the board confirms, both run buttons are disabled and Start shows its spinner
      await waitFor(() => expect(within(bar).getByText(/Starting…/).closest('button')).toBeDisabled());
      expect(within(bar).getByText('■ Stop')).toBeDisabled();
      act(() => live.known(['daily', 'hourly']));
      await waitFor(() => expect(within(bar).getByText('■ Stop')).toBeEnabled());
      fireEvent.click(within(bar).getByText('■ Stop'));
      await waitFor(() => expect(api.stopWorkflow).toHaveBeenCalledTimes(2));
      act(() => live.known([]));
      expect(api.startWorkflow).toHaveBeenCalledTimes(2);
    });

    it('Delete ghosts both triangles in one undo step; nothing is sent [user, 2026-11-23]', async () => {
      const api = boardApi();
      const live = liveStub();
      renderApp(api, { live });
      await loaded();
      act(() => live.known([]));
      const bar = await pickBoth();
      fireEvent.click(within(bar).getByText('Delete'));
      await waitFor(() => expect(ghost('workflow:hourly')).not.toBeNull());
      expect(ghost('workflow:daily')).not.toBeNull();
      expect(api.applyModel).not.toHaveBeenCalled();
      fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
      await waitFor(() => expect(screen.getByTestId('rf__node-wf:daily')).toBeInTheDocument());
      expect(screen.getByTestId('rf__node-wf:hourly')).toBeInTheDocument();
    });

    it('a pick with a running triangle and a step: Delete takes nothing, Output names the running one', async () => {
      const live = liveStub();
      renderApp(boardApi(), { live });
      await loaded();
      act(() => live.known(['daily']));
      fireEvent.click(triangle('daily'));
      fireEvent.click(card('lonely'), { ctrlKey: true });
      const bar = await screen.findByRole('toolbar', { name: 'selection actions' });
      expect(within(bar).getAllByRole('button').map((b) => b.textContent)).toEqual(['Copy', 'Rotate', 'Delete', 'Remove']);
      fireEvent.click(within(bar).getByText('Delete'));
      expect(await screen.findByText('daily is running — stop it first')).toBeInTheDocument();
      expect(screen.getByTestId('rf__node-st:lonely')).toBeInTheDocument();
      expect(screen.getByTestId('rf__node-wf:daily')).toBeInTheDocument();
    });

    it('the Delete key does nothing', async () => {
      const api = boardApi();
      renderApp(api);
      await loaded();
      await pickBoth();
      fireEvent.keyDown(document.body, { key: 'Delete' });
      expect(api.validateModel).not.toHaveBeenCalled();
      expect(screen.getByTestId('rf__node-wf:daily')).toBeInTheDocument();
    });
  });

  describe('selection prune', () => {
    it('a selected workflow that leaves the board leaves workflows', async () => {
      const storage = memoryStorage({ 'acto.view': JSON.stringify({ x: 0, y: 0, zoom: 1, selection: { workflows: ['gone', 'daily'], picks: [] } }) });
      renderApp(boardApi(), { storage });
      await loaded();
      await waitFor(() => expect(JSON.parse(storage.getItem('acto.view')!).selection.workflows).toEqual(['daily']));
    });
  });

  describe('copy and paste', () => {
    it('Copy says what was copied; Ctrl+V pastes new steps without payloads, picks them, one undo step', async () => {
      const session = memoryStorage();
      renderApp(boardApi(), { session });
      await loaded();
      fireEvent.click(card('fetch-orders'));
      await waitFor(() => expect(toolbarLabels()).toEqual(['Copy', 'Rotate', 'Delete', 'Remove']));
      fireEvent.click(inToolbar().getByRole('button', { name: 'Copy' }));
      expect(await screen.findByText('Copied 1 step')).toBeInTheDocument();
      fireEvent.keyDown(document.body, { key: 'v', ctrlKey: true });
      await waitFor(() => expect(steps()).toBe(4));
      expect(await screen.findByText('Pasted 1 step')).toBeInTheDocument();
      expect(await inspector().findByDisplayValue('fetch-orders-2')).toBeInTheDocument();
      expect(JSON.parse(session.getItem('acto.clip')!).pasted).toBe(1);
      expect(saveButton()).toHaveAccessibleName('Push · 1');
      fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
      await waitFor(() => expect(steps()).toBe(3));
    });

    it('says when nothing was copied, and leaves Ctrl+V to a field', async () => {
      renderApp();
      await loaded();
      fireEvent.keyDown(document.body, { key: 'v', ctrlKey: true });
      expect(await screen.findByText('Nothing copied yet')).toBeInTheDocument();
      fireEvent.click(card('expand'));
      fireEvent.keyDown(await inspector().findByDisplayValue('expand'), { key: 'v', ctrlKey: true });
      expect(steps()).toBe(3);
    });
  });

  describe('the Show menu [spec rules 4-10]', () => {
    // weekly's only step is solo; lonely (no workflow) wires to solo, so lonely's Inspector has a chip that opens solo
    const showApi = (over: Parameters<typeof boardApi>[0] = {}) => {
      const base = boardLists();
      return boardApi({
        workflows: [...base.workflows, workflowDto({ id: 'weekly', name: 'weekly', entryStepIds: ['solo'], boardX: 0, boardY: 600 } as object)],
        steps: [...base.steps.map((s) => (s.id === 'lonely' ? { ...s, nextStepIds: ['solo'] } : s)), stepDto('solo', { name: 'solo', boardX: 300, boardY: 600 } as object)],
        ...over,
      });
    };
    const shownOf = (st: Storage) => JSON.parse(st.getItem('acto.shown')!) as { hiddenWorkflows: string[]; shownSchemas: string[]; schemaGroupsAll: string[] };
    const loaded3 = () => screen.findByText('Board loaded: 3 workflows');
    const openShow = () => fireEvent.click(showButton());
    const pull = () => fireEvent.click(screen.getByRole('button', { name: 'Pull' }));

    it('menu hides a workflow; reload keeps it', async () => {
      const storage = view();
      const first = renderApp(showApi(), { storage });
      await loaded3();
      openShow();
      fireEvent.click(screen.getByRole('checkbox', { name: 'weekly' }));
      await waitFor(() => expect(screen.queryByTestId('rf__node-wf:weekly')).toBeNull());
      expect(screen.queryByTestId('rf__node-st:solo')).toBeNull();
      expect(screen.getByTestId('rf__node-wf:daily')).toBeInTheDocument();
      expect(shownOf(storage).hiddenWorkflows).toEqual(['weekly']);
      expect(showButton()).toHaveClass('on');
      first.unmount();
      renderApp(showApi(), { storage });
      await loaded3();
      expect(screen.queryByTestId('rf__node-wf:weekly')).toBeNull();
      expect(screen.getByTestId('rf__node-wf:hourly')).toBeInTheDocument();
      expect(showButton()).toHaveTextContent('2/3');
    });

    it('a pull that removes a hidden workflow drops its id', async () => {
      const storage = memoryStorage({ 'acto.view': JSON.stringify({ x: 0, y: 0, zoom: 1, selection: null }),
        'acto.shown': JSON.stringify({ hiddenWorkflows: ['weekly'], shownSchemas: [], schemaGroupsAll: [] }) });
      const api = showApi();
      renderApp(api, { storage });
      await loaded3();
      // the load keeps the hidden id: weekly is on the board
      expect(shownOf(storage).hiddenWorkflows).toEqual(['weekly']);
      const base = boardLists();
      (api.listWorkflows as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: base.workflows });
      (api.listSteps as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: base.steps });
      pull();
      await waitFor(() => expect(shownOf(storage).hiddenWorkflows).toEqual([]));
      expect(showButton()).not.toHaveClass('on');
    });

    it('after a failed first load, the first Pull that brings the board drops the ids that are gone', async () => {
      const storage = memoryStorage({ 'acto.view': JSON.stringify({ x: 0, y: 0, zoom: 1, selection: null }),
        'acto.shown': JSON.stringify({ hiddenWorkflows: ['gone', 'weekly'], shownSchemas: [], schemaGroupsAll: [] }) });
      const api = showApi();
      const lists = (api.listWorkflows as unknown as ReturnType<typeof vi.fn>);
      const good = await (api.listWorkflows as () => Promise<unknown>)();
      lists.mockResolvedValue({ ok: false, error: { kind: 'http', status: 503, detail: 'unavailable' } });
      renderApp(api, { storage });
      await screen.findByText(/^Could not load the board/);
      lists.mockResolvedValue(good);
      pull();
      expect(await screen.findByTestId('rf__node-wf:daily')).toBeInTheDocument();
      await waitFor(() => expect(shownOf(storage).hiddenWorkflows).toEqual(['weekly']));
    });

    it('a new workflow from Pull is shown; a new orphan from Pull is ticked only if Orphan was all ticked', async () => {
      const pulled = async (shown: object, schemas: string[]) => {
        const storage = memoryStorage({ 'acto.view': JSON.stringify({ x: 0, y: 0, zoom: 1, selection: null }), 'acto.shown': JSON.stringify(shown) });
        const api = boardApi({ schemas: schemas.map((id, i) => schemaDto(id, { boardX: 1200 + 220 * i, boardY: 300 } as object)) });
        const r = renderApp(api, { storage });
        await loaded();
        (api.listWorkflows as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: [...boardLists().workflows, workflowDto({ id: 'fresh', name: 'fresh', entryStepIds: ['lonely'], boardX: 0, boardY: 800 } as object)] });
        (api.listSchemas as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: [...schemas, 'sn2'].map((id, i) => schemaDto(id, { boardX: 1200 + 220 * i, boardY: 300 } as object)) });
        pull();
        expect(await screen.findByTestId('rf__node-wf:fresh')).toBeInTheDocument();
        const out = shownOf(storage);
        r.unmount();
        return out;
      };
      // every orphan ticked: the new orphan arrives ticked
      expect((await pulled({ hiddenWorkflows: ['hourly'], shownSchemas: ['sn'], schemaGroupsAll: ['orphan'] }, ['sn'])).shownSchemas).toEqual(['sn', 'sn2']);
      // one orphan of two ticked: the new one arrives off
      const some = await pulled({ hiddenWorkflows: [], shownSchemas: ['sn'], schemaGroupsAll: [] }, ['sn', 'sm']);
      expect(some.shownSchemas).toEqual(['sn']);
      expect(some.hiddenWorkflows).toEqual([]);
    });

    it('a pick that a board change alone hides is dropped', async () => {
      const storage = memoryStorage({ 'acto.view': JSON.stringify({ x: 0, y: 0, zoom: 1, selection: null }),
        'acto.shown': JSON.stringify({ hiddenWorkflows: ['no-workflow'], shownSchemas: [], schemaGroupsAll: [] }) });
      const api = boardApi();
      renderApp(api, { storage });
      await loaded();
      fireEvent.click(card('expand'));
      await waitFor(() => expect(JSON.parse(storage.getItem('acto.view')!).selection.picks).toEqual([{ kind: 'step', id: 'expand' }]));
      // Pull: fetch-orders no longer wires to expand, so no workflow reaches it and No workflow is unticked
      (api.listSteps as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true,
        value: boardLists().steps.map((s) => (s.id === 'fetch' ? { ...s, nextStepIds: [] } : s)) });
      fireEvent.click(screen.getByRole('button', { name: 'Pull' }));
      await waitFor(() => expect(screen.queryByTestId('rf__node-st:expand')).toBeNull());
      await waitFor(() => expect(JSON.parse(storage.getItem('acto.view')!).selection.picks).toEqual([]));
      expect(JSON.parse(storage.getItem('acto.shown')!).hiddenWorkflows).toEqual(['no-workflow']);
    });

    it('hiding drops picks on hidden items', async () => {
      const storage = view();
      renderApp(showApi(), { storage });
      await loaded3();
      fireEvent.click(card('solo'));
      fireEvent.click(card('lonely'), { ctrlKey: true });
      await waitFor(() => expect(JSON.parse(storage.getItem('acto.view')!).selection.picks).toEqual([{ kind: 'step', id: 'solo' }, { kind: 'step', id: 'lonely' }]));
      openShow();
      fireEvent.click(screen.getByRole('checkbox', { name: 'weekly' }));
      await waitFor(() => expect(JSON.parse(storage.getItem('acto.view')!).selection.picks).toEqual([{ kind: 'step', id: 'lonely' }]));
    });

    it('an Inspector chip on a hidden step shows its workflow', async () => {
      const storage = view();
      renderApp(showApi(), { storage });
      await loaded3();
      openShow();
      fireEvent.click(screen.getByRole('checkbox', { name: 'weekly' }));
      await waitFor(() => expect(screen.queryByTestId('rf__node-st:solo')).toBeNull());
      fireEvent.click(card('lonely'));
      fireEvent.click(await inspector().findByRole('button', { name: 'Open step solo' }));
      expect(await screen.findByTestId('rf__node-st:solo')).toBeInTheDocument();
      expect(screen.getByTestId('rf__node-wf:weekly')).toBeInTheDocument();
      expect(shownOf(storage).hiddenWorkflows).toEqual([]);
    });

    it('no board chip; the Show button counts 4/6 shown', async () => {
      const storage = view();
      const six = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'].map((id, i) => workflowDto({ id, name: id, entryStepIds: [], boardX: 0, boardY: 200 * i } as object));
      renderApp(boardApi({ workflows: six }), { storage });
      expect(await screen.findByText('Board loaded: 6 workflows')).toBeInTheDocument();
      expect(document.querySelector('.board-chip')).toBeNull();
      openShow();
      fireEvent.click(screen.getByRole('checkbox', { name: 'a2' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'a5' }));
      await waitFor(() => expect(document.querySelector('.show-n')).toHaveTextContent(/^4\/6$/));
      // No workflow unticked alone is a workflow row unticked too, but no real workflow is hidden
      fireEvent.click(screen.getByRole('button', { name: 'All workflows' }));
      fireEvent.click(screen.getByRole('checkbox', { name: 'steps in no workflow' }));
      await waitFor(() => expect(document.querySelector('.board-chip')).toBeNull());
    });

    it('Layers, Show and Board only are the View group after the logo; Discard · Pull · Push the Changes group on the right, then the theme; nothing is over the board [top bar strip, 12-15]', async () => {
      renderApp();
      await loaded();
      const names = (sel: string) => [...document.querySelectorAll(sel)].map((e) => e.getAttribute('aria-label') ?? e.textContent);
      expect(names('.tb-grp.view > .show-wrap > button, .tb-grp.view > button').map((n) => n!.replace(/\d.*$/, '').trim())).toEqual(['Layers', 'Show', 'Board only']);
      expect(names('.topbar-actions > .tb-grp.changes button:not(.changes-menu)')).toEqual(['Discard', 'Pull', 'Push']);
      expect(document.querySelector('.topbar-actions')!.lastElementChild).toHaveClass('tb-ico', 'theme-toggle');
      expect(document.querySelector('.board-btns')).toBeNull();
    });
  });

  describe('schemas mode', () => {
    // p1 (used by every step) takes sx as its input; sx's stored place lies right under fetch-orders (300, 0); sn is an orphan beside lonely (900..1110, 0)
    const schemaApi = () => boardApi({
      processors: [processorDto('p1', { name: 'proc', inputSchemaId: 'sx' })],
      schemas: [schemaDto('sx', { boardX: 300, boardY: 0 } as object), schemaDto('sn', { boardX: 1120, boardY: 0 } as object)],
    });
    const xy = (id: string) => {
      const m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec((screen.getByTestId(`rf__node-${id}`) as HTMLElement).style.transform)!;
      return { x: Number(m[1]), y: Number(m[2]) };
    };
    it('turning schemas on places unplaced cards: a schema hidden under a step is settled, with no undo step', async () => {
      const storage = view();
      renderApp(schemaApi(), { storage });
      await loaded();
      expect(screen.queryByTestId('rf__node-sc:sx')).toBeNull();
      expect(showButton().querySelector('.schemas-n')).toHaveTextContent('1');
      fireEvent.click(showButton());
      fireEvent.click(screen.getByRole('button', { name: 'All schemas' }));
      expect(JSON.parse(storage.getItem('acto.shown')!).shownSchemas.sort()).toEqual(['sn', 'sx']);
      await screen.findByTestId('rf__node-sc:sx');
      const at = xy('sc:sx');
      // clear of fetch-orders (300, 0, 210 × 92)
      expect(at.x >= 510 || at.x + 190 <= 300 || at.y >= 92 || at.y + 52 <= 0).toBe(true);
      fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
      expect(xy('sc:sx')).toEqual(at);
    });
    it('turning it off drops schema and processor picks', async () => {
      const storage = memoryStorage({ 'acto.view': JSON.stringify({ x: 0, y: 0, zoom: 1, selection: null }), 'acto.schemas': '1' });
      renderApp(schemaApi(), { storage });
      await loaded();
      fireEvent.click(await screen.findByText('schema-sn'));
      fireEvent.click(card('expand'), { ctrlKey: true });
      expect(JSON.parse(storage.getItem('acto.view')!).selection.picks).toEqual([{ kind: 'schema', id: 'sn' }, { kind: 'step', id: 'expand' }]);
      fireEvent.click(showButton());
      fireEvent.click(screen.getByRole('button', { name: 'No schemas' }));
      expect(JSON.parse(storage.getItem('acto.shown')!).shownSchemas).toEqual([]);
      expect(storage.getItem('acto.schemas')).toBeNull();
      expect(screen.queryByTestId('rf__node-sc:sn')).toBeNull();
      expect(JSON.parse(storage.getItem('acto.view')!).selection.picks).toEqual([{ kind: 'step', id: 'expand' }]);
    });
    it('deleting the only ticked orphan keeps the mode on and its ghost drawn; Undo brings it back ticked [spec rule 3]', async () => {
      const storage = memoryStorage({ 'acto.view': JSON.stringify({ x: 0, y: 0, zoom: 1, selection: null }),
        'acto.shown': JSON.stringify({ hiddenWorkflows: [], shownSchemas: ['sn'], schemaGroupsAll: ['orphan'] }) });
      renderApp(schemaApi(), { storage });
      await loaded();
      fireEvent.click(await screen.findByText('schema-sn'));
      await waitFor(() => expect(toolbarLabels()).toContain('Delete'));
      fireEvent.click(inToolbar().getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(ghost('schema:sn')).not.toBeNull());
      expect(JSON.parse(storage.getItem('acto.shown')!).shownSchemas).toEqual(['sn']);
      fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
      await screen.findByTestId('rf__node-sc:sn');
      expect(JSON.parse(storage.getItem('acto.shown')!)).toEqual({ hiddenWorkflows: [], shownSchemas: ['sn'], schemaGroupsAll: ['orphan'], hiddenCaches: [] });
    });
    it('a nudge of a schema into a step is refused', async () => {
      const storage = memoryStorage({ 'acto.view': JSON.stringify({ x: 0, y: 0, zoom: 1, selection: null }), 'acto.schemas': '1' });
      renderApp(schemaApi(), { storage });
      await loaded();
      fireEvent.click(await screen.findByText('schema-sn'));
      expect(xy('sc:sn')).toEqual({ x: 1120, y: 0 });
      fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
      await waitFor(() => expect(xy('sc:sn')).toEqual({ x: 1112, y: 0 }));
      // 8 more would lie over lonely (900..1110): refused
      fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
      expect(xy('sc:sn')).toEqual({ x: 1112, y: 0 });
    });
  });

  it('a toolbox Workflow dropped on the board makes a triangle at the drop point and selects it', async () => {
    renderApp();
    await loaded();
    const pane = document.querySelector('.react-flow') as HTMLElement;
    const data = { getData: (k: string) => (k === 'application/acto' ? '{"kind":"workflow"}' : ''), dropEffect: '' };
    // jsdom's drag events carry no pointer position: give them one
    const at = (ev: Event) => { Object.defineProperties(ev, { clientX: { value: 500 }, clientY: { value: 300 }, dataTransfer: { value: data } }); return ev; };
    fireEvent(pane, at(createEvent.dragOver(pane)));
    fireEvent(pane, at(createEvent.drop(pane)));
    expect(await screen.findByText('untitled created — it is stored only when you push')).toBeInTheDocument();
    expect(await inspector().findByDisplayValue('untitled')).toBeInTheDocument();
    const node = screen.getByTestId(/^rf__node-wf:(?!daily|hourly)/) as HTMLElement;
    await waitFor(() => expect(node.style.transform).toMatch(/translate\(440px,\s*248px\)/));
    expect(saveButton()).toHaveAccessibleName('Push · 1');
  });

  it('a drop selects only the new item, whatever was selected before', async () => {
    renderApp();
    await loaded();
    // a step is selected: a click on a triangle would keep it, a drop must not
    fireEvent.click(card('expand'));
    expect(await inspector().findByDisplayValue('expand')).toBeInTheDocument();
    const pane = document.querySelector('.react-flow') as HTMLElement;
    const data = { getData: (k: string) => (k === 'application/acto' ? '{"kind":"workflow"}' : ''), dropEffect: '' };
    const at = (ev: Event) => { Object.defineProperties(ev, { clientX: { value: 500 }, clientY: { value: 300 }, dataTransfer: { value: data } }); return ev; };
    fireEvent(pane, at(createEvent.dragOver(pane)));
    fireEvent(pane, at(createEvent.drop(pane)));
    expect(await inspector().findByDisplayValue('untitled')).toBeInTheDocument();
    expect(inspector().queryByDisplayValue('expand')).toBeNull();
    await waitFor(() => expect(card('expand').closest('.node')).not.toHaveClass('sel'));
  });

  it('switches theme from the topbar button and remembers it', async () => {
    const st = memoryStorage();
    renderApp(fakeApi(), { storage: st });
    fireEvent.click(await screen.findByRole('button', { name: 'Dark' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(st.getItem('acto.theme')).toBe('dark');
    fireEvent.click(screen.getByRole('button', { name: 'Light' }));
    expect(document.documentElement.dataset.theme).toBe('light');
  });
});

describe('App chat', () => {
  it('shows the chat pane in its panel; a chat that is not configured leaves the board loading as usual', async () => {
    const aiFetch = vi.fn(async () => new Response('{}', { status: 503 })) as unknown as typeof fetch;
    render(<App api={boardApi()} live={liveStub()} storage={memoryStorage()} session={memoryStorage()} aiFetch={aiFetch} />);
    const chat = document.querySelector('[data-panel="chat"]') as HTMLElement;
    expect(within(chat).getByRole('button', { name: 'New chat' })).toBeInTheDocument();
    expect(await within(chat).findByText(/^The chat is not configured/)).toBeInTheDocument();
    expect(await screen.findByText('Board loaded: 2 workflows')).toBeInTheDocument();
  });
});

describe('the list behind Push\'s count [user, 2026-12-13]', () => {
  it('is off with nothing to push; open, it lists each unsaved row in short, and a line selects its row', async () => {
    const api = boardApi();
    renderApp(api);
    await loaded();
    const caret = () => screen.getByRole('button', { name: 'List the unsaved changes' });
    expect(caret()).toBeDisabled();
    // a delete: one row, shown struck through and not clickable
    fireEvent.click(card('lonely'));
    await waitFor(() => expect(toolbarLabels()).toEqual(['Copy', 'Rotate', 'Delete', 'Remove']));
    fireEvent.click(inToolbar().getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(saveButton()).toHaveAccessibleName('Push · 1'));
    fireEvent.click(caret());
    const pop = within(screen.getByRole('dialog', { name: 'Unsaved changes' }));
    // one unit with Push
    expect(caret().closest('.push-split')).toBe(saveButton().closest('.push-split'));
    expect(pop.getByText('Changes the workflows')).toBeInTheDocument();
    expect(pop.queryByText('Layout only')).toBeNull();
    const gone = document.querySelector('.chg-it[data-key="step:lonely"]')!;
    expect(gone.tagName).toBe('DIV');
    expect(gone).toHaveTextContent('lonely');
    expect(gone).toHaveTextContent('deleted');
    expect(pop.getByText('1 unsaved row · 1 workflow change · 0 layout only')).toBeInTheDocument();
    // Esc closes it
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Unsaved changes' })).toBeNull();
  });

  it('a changed row\'s line names what changed and opens the row', async () => {
    const api = boardApi();
    const steps0 = (await api.listSteps()) as { ok: true; value: object[] };
    (api.listSteps as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: [...steps0.value, { ...steps0.value[2], id: 'nowhere', name: 'nowhere', boardX: null, boardY: null }] });
    renderApp(api);
    await loaded();
    expect(saveButton()).toHaveAccessibleName('Push · 1');
    fireEvent.click(screen.getByRole('button', { name: 'List the unsaved changes' }));
    const line = document.querySelector('.chg-it[data-key="step:nowhere"]') as HTMLElement;
    expect(line.tagName).toBe('BUTTON');
    expect(line).toHaveTextContent('nowhere');
    expect(line).toHaveTextContent('moved');
    // a placed location only: layout, not a workflow change
    expect(line.closest('[data-effect]')!.getAttribute('data-effect')).toBe('layout');
    expect(screen.getByText('Layout only')).toBeInTheDocument();
    fireEvent.click(line);
    expect(screen.queryByRole('dialog', { name: 'Unsaved changes' })).toBeNull();
    await waitFor(() => expect(document.querySelector('.inspector-note, [data-panel="inspector"]')!.textContent).toMatch(/nowhere/));
  });
});
