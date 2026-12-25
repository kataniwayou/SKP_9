import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CopyButton, COPIED_MS } from './CopyButton';
import { SelectionBar } from './SelectionBarView';
import { ItemToolbar } from './ItemToolbar';
import { ToolbarContext } from './nodes/boardContext';

describe('every Copy button shows a ✓ for two seconds once it has copied [user, 2026-12-25]', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('copies, shows the ✓ on top of its ghosted label (width kept, "Copied" to a screen reader), then its label again after 2 s', () => {
    const onCopy = vi.fn();
    render(<CopyButton onCopy={onCopy} />);
    const b = screen.getByRole('button', { name: 'Copy' });
    fireEvent.click(b);
    expect(onCopy).toHaveBeenCalledTimes(1);
    expect(b).toHaveClass('copied');
    expect(b).toHaveAccessibleName('Copied');
    expect(b.querySelector('.copy-ok')!.textContent).toBe('✓');
    expect(b.querySelector('.copy-label')!.textContent).toBe('Copy');
    act(() => { vi.advanceTimersByTime(COPIED_MS - 1); });
    expect(b).toHaveClass('copied');
    act(() => { vi.advanceTimersByTime(1); });
    expect(b).not.toHaveClass('copied');
    expect(b.querySelector('.copy-ok')).toBeNull();
    expect(b).toHaveAccessibleName('Copy');
  });

  it('a second click inside the 2 s copies again and holds the ✓ 2 s from that click', () => {
    const onCopy = vi.fn();
    render(<CopyButton onCopy={onCopy} />);
    const b = screen.getByRole('button');
    fireEvent.click(b);
    act(() => { vi.advanceTimersByTime(1500); });
    fireEvent.click(b);
    expect(onCopy).toHaveBeenCalledTimes(2);
    act(() => { vi.advanceTimersByTime(1500); });
    expect(b).toHaveClass('copied');
    act(() => { vi.advanceTimersByTime(500); });
    expect(b).not.toHaveClass('copied');
  });

  it('the multi-selection bar\'s Copy and a single pick\'s toolbar Copy are both CopyButtons', () => {
    const acts = { copy: vi.fn(), del: vi.fn(), removeNow: vi.fn(), restore: vi.fn(), dismiss: vi.fn(), start: vi.fn(), stop: vi.fn() };
    const { unmount } = render(<SelectionBar bar={{ count: 2, copy: true, del: true, removeNow: false, restore: false, dismiss: false, run: false }} actions={acts} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(acts.copy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Copied' })).toHaveClass('copy-btn');
    unmount();
    const copy = vi.fn();
    render(<ToolbarContext.Provider value={() => [{ label: 'Copy', copy: true, onClick: copy }, { label: 'Delete', tone: 'danger', onClick: vi.fn() }]}>
      <ItemToolbar pick={{ kind: 'step', id: 's' } as never} />
    </ToolbarContext.Provider>);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(copy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Copied' })).toHaveClass('copy-btn');
    expect(screen.getByRole('button', { name: 'Delete' })).not.toHaveClass('copy-btn');
  });
});
