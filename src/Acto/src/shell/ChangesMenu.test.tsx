import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ChangeLine } from '../design/changeLines';
import { ChangesMenu } from './ChangesMenu';

const line: ChangeLine = { key: 'step:s1', op: 'changed', kind: 'step', id: 's1', name: 'tick', version: '1.0.0', fields: [], layout: ['moved'], effect: 'layout' };

/** The list beside other things that take Esc: a text field, another popup, an open picker's button. */
function setup() {
  render(
    <>
      <ChangesMenu count={1} lit lines={() => [line]} workflowName={() => undefined} onOpen={vi.fn()}>
        <button type="button">Push · 1</button>
      </ChangesMenu>
      <input aria-label="field" />
      <div role="dialog" aria-label="other"><button type="button">in other</button></div>
      <button type="button" aria-expanded="true">picker</button>
    </>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'List the unsaved changes' }));
  expect(screen.getByRole('dialog', { name: 'Unsaved changes' })).toBeInTheDocument();
  const after = vi.fn();
  document.addEventListener('keydown', after);
  return { after, done: () => document.removeEventListener('keydown', after) };
}

describe('ChangesMenu Esc', () => {
  it('Esc in the list closes it, refocuses the caret, and goes no further', () => {
    const { after, done } = setup();
    fireEvent.keyDown(screen.getByRole('button', { name: /tick/ }), { key: 'Escape' });
    done();
    expect(screen.queryByRole('dialog', { name: 'Unsaved changes' })).toBeNull();
    expect(screen.getByRole('button', { name: 'List the unsaved changes' })).toHaveFocus();
    expect(after).not.toHaveBeenCalled();
  });

  it('Esc with the focus nowhere in particular (the board) closes it and goes no further', () => {
    const { after, done } = setup();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    done();
    expect(screen.queryByRole('dialog', { name: 'Unsaved changes' })).toBeNull();
    expect(after).not.toHaveBeenCalled();
  });

  it.each([
    ['a text field', () => screen.getByRole('textbox', { name: 'field' })],
    ['another popup', () => screen.getByRole('button', { name: 'in other' })],
    ['an open picker', () => screen.getByRole('button', { name: 'picker' })],
  ])('Esc in %s is left to it: the list stays open and the key goes on', (_, target) => {
    const { after, done } = setup();
    fireEvent.keyDown(target(), { key: 'Escape' });
    done();
    expect(screen.getByRole('dialog', { name: 'Unsaved changes' })).toBeInTheDocument();
    expect(after).toHaveBeenCalledTimes(1);
  });
});
