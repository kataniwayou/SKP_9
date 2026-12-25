import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Bar } from './selectionBar';
import { SelectionBar, type BarActions } from './SelectionBarView';

const labels = () => screen.queryAllByRole('button').map((b) => b.textContent);
const bar = (count: number, over: Partial<Bar> = {}): Bar => ({ count, copy: false, del: false, removeNow: false, restore: false, dismiss: false, run: false, ...over });
const acts = (): BarActions => ({ copy: vi.fn(), del: vi.fn(), removeNow: vi.fn(), restore: vi.fn(), dismiss: vi.fn(), start: vi.fn(), stop: vi.fn() });

describe('SelectionBar', () => {
  it('steps: the pill, Copy and Delete', () => {
    const a = acts();
    render(<SelectionBar bar={bar(3, { copy: true, del: true })} actions={a} />);
    expect(screen.getByText('3 SELECTED')).toBeInTheDocument();
    expect(labels()).toEqual(['Copy', 'Delete', 'Remove']);
    fireEvent.click(screen.getByText('Copy')); fireEvent.click(screen.getByText('Delete'));
    expect(a.copy).toHaveBeenCalledTimes(1); expect(a.del).toHaveBeenCalledTimes(1);
  });
  it('a step and a cache: Delete and a greyed Remove', () => {
    render(<SelectionBar bar={bar(2, { del: true })} actions={acts()} />);
    expect(labels()).toEqual(['Delete', 'Remove']);
  });
  it('nothing in common: only the text', () => {
    render(<SelectionBar bar={bar(2)} actions={acts()} />);
    expect(screen.getByText('no action in common')).toBeInTheDocument();
    expect(labels()).toEqual([]);
  });
  it('ghosts: Restore and Dismiss (was Remove [user, 2026-12-17])', () => {
    const a = acts();
    render(<SelectionBar bar={bar(2, { restore: true, dismiss: true })} actions={a} />);
    expect(labels()).toEqual(['Restore', 'Dismiss']);
    fireEvent.click(screen.getByText('Restore')); fireEvent.click(screen.getByText('Dismiss'));
    expect(a.restore).toHaveBeenCalledTimes(1); expect(a.dismiss).toHaveBeenCalledTimes(1);
  });
  it('Remove beside Delete when BaseAPI holds every pick; asked once in the bar [user, 2026-12-17]', () => {
    const a = acts();
    const { rerender } = render(<SelectionBar bar={bar(2, { copy: true, del: true, removeNow: true })} actions={a} />);
    expect(labels()).toEqual(['Copy', 'Delete', 'Remove']);
    fireEvent.click(screen.getByText('Remove'));
    expect(a.removeNow).toHaveBeenCalledTimes(1);
    const yes = vi.fn(), no = vi.fn();
    rerender(<SelectionBar bar={bar(2, { copy: true, del: true, removeNow: true })} actions={a} confirm={{ text: 'Remove these 2 items?', yes, no }} />);
    expect(screen.getByText('Remove these 2 items?')).toBeInTheDocument();
    expect(labels()).toEqual(['Remove', 'Cancel']);
    fireEvent.click(screen.getByText('Remove')); fireEvent.click(screen.getByText('Cancel'));
    expect(yes).toHaveBeenCalledTimes(1); expect(no).toHaveBeenCalledTimes(1);
  });
  it('Remove is shown greyed while a pick is not saved yet [user, 2026-12-24]', () => {
    render(<SelectionBar bar={bar(2, { copy: true, del: true, removeNow: false })} actions={acts()} />);
    expect(labels()).toEqual(['Copy', 'Delete', 'Remove']);
    expect(screen.getByText('Remove')).toBeDisabled();
    expect(screen.getByText('Remove')).toHaveAttribute('title', 'Not all saved yet');
  });
  it('triangles: Start, Stop and Delete', () => {
    const a = acts();
    render(<SelectionBar bar={bar(2, { run: true, del: true })} actions={a} />);
    expect(labels()).toEqual(['▶ Start', '■ Stop', 'Delete', 'Remove']);
    fireEvent.click(screen.getByRole('button', { name: '▶ Start' })); fireEvent.click(screen.getByRole('button', { name: '■ Stop' }));
    expect(a.start).toHaveBeenCalledTimes(1); expect(a.stop).toHaveBeenCalledTimes(1);
  });
  it('Start is disabled when the bar says so (a never-saved triangle is picked) [user, 2026-11-23 rev 2]', () => {
    render(<SelectionBar bar={bar(2, { run: true, del: true })} actions={acts()} startDisabled />);
    expect(screen.getByRole('button', { name: '▶ Start' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '■ Stop' })).toBeEnabled();
  });
});
