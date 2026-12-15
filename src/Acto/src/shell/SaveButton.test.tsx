import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ConflictGroup, DiscardButton, SaveButton, saveLabel } from './SaveButton';

describe('SaveButton', () => {
  it('reads Save, Save · N or Saving…', () => {
    expect(saveLabel(0, false)).toBe('Push');
    expect(saveLabel(3, false)).toBe('Push · 3');
    expect(saveLabel(3, true)).toBe('Pushing…');
  });
  it('is disabled with nothing changed or while saving, and saves when pressed', () => {
    const onSave = vi.fn();
    const { rerender } = render(<SaveButton unsaved={0} saving={false} onSave={onSave} />);
    expect(screen.getByRole('button')).toBeDisabled();
    rerender(<SaveButton unsaved={2} saving={false} onSave={onSave} />);
    fireEvent.click(screen.getByRole('button', { name: 'Push · 2' }));
    expect(onSave).toHaveBeenCalledTimes(1);
    rerender(<SaveButton unsaved={2} saving onSave={onSave} />);
    expect(screen.getByRole('button', { name: 'Pushing…' })).toBeDisabled();
  });
  it('is disabled while Save is blocked (outcome unknown)', () => {
    render(<SaveButton unsaved={2} saving={false} blocked onSave={vi.fn()} />);
    expect(screen.getByRole('button')).toBeDisabled();
  });
  it('is the one solid button when it can push, its count a pill [top bar strip, 12-15]', () => {
    render(<SaveButton unsaved={5} saving={false} onSave={vi.fn()} />);
    const b = screen.getByRole('button', { name: 'Push · 5' });
    expect(b).toHaveClass('tb-b', 'pri');
    expect(b.querySelector('.n')).toHaveTextContent('5');
  });
  it('waits while rows are in conflict, and says to settle them first [top bar strip, 12-15]', () => {
    render(<SaveButton unsaved={2} saving={false} conflicts={1} onSave={vi.fn()} />);
    const b = screen.getByRole('button', { name: 'Push · 2' });
    expect(b).toBeDisabled();
    expect(b).not.toHaveClass('pri');
    expect(b).toHaveAttribute('title', 'Settle the conflicts first: Take stored or Keep mine');
  });
});

describe('ConflictGroup [top bar strip, 12-15]', () => {
  it('is hidden with no stale rows; else one amber group says how many and offers Take stored and Keep mine', () => {
    const onTake = vi.fn(), onKeep = vi.fn();
    const { rerender, container } = render(<ConflictGroup count={0} saving={false} onTake={onTake} onKeep={onKeep} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<ConflictGroup count={2} saving={false} onTake={onTake} onKeep={onKeep} />);
    const g = screen.getByRole('group', { name: 'Conflicts' });
    expect(g).toHaveClass('tb-grp', 'warn');
    expect(g).toHaveTextContent('2 changed elsewhere');
    fireEvent.click(screen.getByRole('button', { name: 'Take stored' }));
    expect(onTake).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Keep mine' }));
    expect(onKeep).toHaveBeenCalledTimes(1);
    rerender(<ConflictGroup count={1} saving onTake={onTake} onKeep={onKeep} />);
    expect(screen.getByRole('group', { name: 'Conflicts' })).toHaveTextContent('1 changed elsewhere');
    expect(screen.getByRole('button', { name: 'Take stored' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Keep mine' })).toBeDisabled();
  });
});

describe('DiscardButton [user, 2026-11-25]', () => {
  it('is disabled with nothing unsaved or while saving, and discards on a click otherwise', () => {
    const onDiscard = vi.fn();
    const { rerender } = render(<DiscardButton unsaved={0} saving={false} onDiscard={onDiscard} />);
    expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled();
    rerender(<DiscardButton unsaved={3} saving={false} onDiscard={onDiscard} />);
    const b = screen.getByRole('button', { name: 'Discard' });
    expect(b).toBeEnabled();
    expect(b).toHaveAttribute('title', 'Discard all 3 unsaved changes (Ctrl+Z brings them back)');
    fireEvent.click(b);
    expect(onDiscard).toHaveBeenCalledTimes(1);
    rerender(<DiscardButton unsaved={3} saving onDiscard={onDiscard} />);
    expect(screen.getByRole('button', { name: 'Discard' })).toBeDisabled();
  });
});
