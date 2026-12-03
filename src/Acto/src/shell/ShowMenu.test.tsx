import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ShowMenu, type ShowMenuProps } from './ShowMenu';

const wf = (id: string, name: string, group: 'running' | 'stopped' | 'none', steps = 2, shown = true) => ({ id, name, group, steps, shown });
const sc = (id: string, name: string, group: 'orphan' | 'held' | 'wired', shown = false) => ({ id, name, version: '1.0.0', group, where: 'x', shown });

type Rows = Exclude<ShowMenuProps['rows'], () => unknown>;
const props = (over: Partial<ShowMenuProps> & { rows?: Rows } = {}): ShowMenuProps & { rows: Rows } => ({
  rows: {
    workflows: [wf('a', 'archive', 'running'), wf('em1', 'ems-in', 'stopped', 1), wf('em2', 'ems-out', 'stopped'), wf('z', 'zeta', 'stopped'), wf('no-workflow', 'steps in no workflow', 'none', 3)],
    schemas: [sc('o1', 'old-feed', 'orphan'), sc('h1', 'held-one', 'held'), sc('w1', 'wired-a', 'wired'), sc('w2', 'wired-b', 'wired')],
  },
  orphans: 1, isDefault: true, onWorkflows: vi.fn(), onSchemas: vi.fn(), ...over,
});
const open = (p = props()) => { render(<ShowMenu {...p} />); fireEvent.click(screen.getByRole('button', { name: /^Show/ })); return p; };

describe('ShowMenu', () => {
  it('button: Show, red orphan count always, 4/4 when a workflow is hidden, schema count when ticked, .on unless default', () => {
    const { rerender } = render(<ShowMenu {...props()} />);
    const b = screen.getByRole('button', { name: /^Show/ });
    expect(b).toHaveAttribute('title', 'Choose what the board shows');
    expect(b).not.toHaveClass('on');
    expect(b.querySelector('.schemas-n')).toHaveTextContent('1');
    expect(b.querySelector('.show-n')).toBeNull();
    const p = props({ isDefault: false });
    p.rows.workflows[3] = wf('z', 'zeta', 'stopped', 2, false);
    p.rows.schemas[0] = sc('o1', 'old-feed', 'orphan', true);
    rerender(<ShowMenu {...p} />);
    expect(b).toHaveClass('on');
    const ns = [...b.querySelectorAll('.show-n')].map((n) => n.textContent);
    expect(ns).toEqual(['3/4', '1']);
  });

  it('rows given as a function are made only while the menu is open; the button reads the counts meanwhile', () => {
    const p = props();
    const make = vi.fn(() => p.rows);
    render(<ShowMenu {...p} rows={make} counts={{ workflows: 4, workflowsShown: 3, anyHidden: true, schemasShown: 2 }} />);
    expect(make).not.toHaveBeenCalled();
    const b = screen.getByRole('button', { name: /^Show/ });
    expect([...b.querySelectorAll('.show-n')].map((n) => n.textContent)).toEqual(['3/4', '2']);
    fireEvent.click(b);
    expect(make).toHaveBeenCalled();
    expect(screen.getByRole('checkbox', { name: 'ems-in' })).toBeInTheDocument();
  });

  it('opens on click; Esc closes and refocuses the button; click outside closes', () => {
    open();
    expect(screen.getByRole('dialog', { name: 'What the board shows' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByPlaceholderText('Find a workflow or schema'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: /^Show/ })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: /^Show/ }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('dialog')).toBeNull();
    // Esc closes it with the focus anywhere, and goes no further
    fireEvent.click(screen.getByRole('button', { name: /^Show/ }));
    const after = vi.fn();
    document.addEventListener('keydown', after);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    document.removeEventListener('keydown', after);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(after).not.toHaveBeenCalled();
  });

  it('rows grouped Running / Stopped / No workflow and Orphan / Held / Wired with the exact copy', () => {
    open();
    const d = screen.getByRole('dialog');
    for (const t of ['Workflows', 'Schemas', 'Running', 'Stopped', 'No workflow', 'Orphan', 'Held', 'Wired', 'steps in no workflow', '1 step', '2 steps', '3 steps', 'off', '4 of 4'])
      expect(within(d).getAllByText(t).length).toBeGreaterThan(0);
    expect(within(d).getByText('A view only: the draft, Push and Pull still cover everything. Wired schemas show only while one of their steps is shown.')).toBeInTheDocument();
    expect(within(d).getByPlaceholderText('Find a workflow or schema')).toBeInTheDocument();
    const text = d.textContent!;
    expect(text.indexOf('Running')).toBeLessThan(text.indexOf('Stopped'));
    expect(text.indexOf('Stopped')).toBeLessThan(text.indexOf('No workflow'));
    expect(text.indexOf('Orphan')).toBeLessThan(text.indexOf('Held'));
    expect(text.indexOf('Held')).toBeLessThan(text.indexOf('Wired'));
    expect(d.querySelectorAll('.dotrun')).toHaveLength(1);
  });

  it("group tick acts on the search's rows only; indeterminate when partly ticked", () => {
    const p = props();
    p.rows.workflows[2] = wf('em2', 'ems-out', 'stopped', 2, false);
    open(p);
    fireEvent.change(screen.getByPlaceholderText('Find a workflow or schema'), { target: { value: 'ems' } });
    const g = screen.getByRole('checkbox', { name: 'Stopped' }) as HTMLInputElement;
    expect(g.indeterminate).toBe(true);
    fireEvent.click(g);
    expect(p.onWorkflows).toHaveBeenCalledWith(['em1', 'em2'], true);
  });

  it('All / None per section call back with every id of that section, ignoring the search', () => {
    const p = open();
    fireEvent.change(screen.getByPlaceholderText('Find a workflow or schema'), { target: { value: 'ems' } });
    fireEvent.click(screen.getByRole('button', { name: 'All workflows' }));
    expect(p.onWorkflows).toHaveBeenCalledWith(['a', 'em1', 'em2', 'z', 'no-workflow'], true);
    fireEvent.click(screen.getByRole('button', { name: 'No schemas' }));
    expect(p.onSchemas).toHaveBeenCalledWith(['o1', 'h1', 'w1', 'w2'], false);
  });

  it('search filters both sections, case-insensitive; an empty section says so', () => {
    open();
    fireEvent.change(screen.getByPlaceholderText('Find a workflow or schema'), { target: { value: 'WIRED' } });
    expect(screen.getByText('No workflow matches.')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'wired-a 1.0.0' })).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'held-one 1.0.0' })).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('Find a workflow or schema'), { target: { value: 'ARCH' } });
    expect(screen.getByRole('checkbox', { name: 'archive' })).toBeInTheDocument();
    expect(screen.getByText('No schema matches.')).toBeInTheDocument();
  });

  it('a row tick calls back with its id', () => {
    const p = open();
    fireEvent.click(screen.getByRole('checkbox', { name: 'zeta' }));
    expect(p.onWorkflows).toHaveBeenCalledWith(['z'], false);
    fireEvent.click(screen.getByRole('checkbox', { name: 'old-feed 1.0.0' }));
    expect(p.onSchemas).toHaveBeenCalledWith(['o1'], true);
  });
});
