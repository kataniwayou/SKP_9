import { fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createOutputStore, OutputProvider } from './outputStore';
import { OutputPanel } from './OutputPanel';
import { failLine } from './failure';

describe('OutputPanel', () => {
  it('shows newest first when asked, and Clear all empties it', () => {
    const o = createOutputStore(null); o.log('first'); o.log('second');
    render(<OutputProvider store={o}><OutputPanel /></OutputProvider>);
    expect(screen.getByText('2 messages')).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('first');
    fireEvent.click(screen.getByRole('button', { name: 'Newest first' }));
    expect(screen.getByRole('button', { name: 'Newest first' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent('second');
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(screen.getByText('No messages.')).toBeInTheDocument();
  });

  it('counts one message in the singular and scrolls to the end in Newest last', () => {
    const o = createOutputStore(null);
    render(<OutputProvider store={o}><OutputPanel /></OutputProvider>);
    const body = screen.getByText('No messages.').parentElement as HTMLElement;
    Object.defineProperty(body, 'scrollHeight', { configurable: true, value: 500 });
    act(() => o.log('one'));
    expect(screen.getByText('1 message')).toBeInTheDocument();
    expect(body.scrollTop).toBe(500);
  });
  describe('failure lines for the chat [user, 2026-12-01]', () => {
    const id = '3f2a9c1e-0000-4000-8000-000000000001';
    const line = failLine({ what: 'Save refused', ref: { kind: 'step', name: 'fetch', version: '1.0.0', id }, reason: 'Name is too long', fix: 'shorten it, then save' });

    it('shows the id collapsed, whole in the text (a copied line carries it), and whole on a click', () => {
      const o = createOutputStore(null); o.log(line, 'error');
      render(<OutputProvider store={o}><OutputPanel /></OutputProvider>);
      const oid = screen.getByRole('button', { name: id });
      expect(oid).toHaveClass('oid');
      expect(oid).toHaveAttribute('aria-expanded', 'false');
      expect(screen.getAllByRole('listitem')[0]!.querySelector('.k-err')).toHaveTextContent(line);
      fireEvent.click(oid);
      expect(oid).toHaveAttribute('aria-expanded', 'true');
      expect(oid).toHaveClass('open');
      fireEvent.keyDown(oid, { key: 'Enter' });
      expect(oid).toHaveAttribute('aria-expanded', 'false');
    });

    it('Ask chat is on red lines only, and sends the line as it would be pasted', () => {
      const o = createOutputStore(null);
      o.log('Board loaded: 2 workflows', 'ok'); o.log('Nothing to copy', 'warn'); o.log(line, 'error');
      const onAsk = vi.fn();
      render(<OutputProvider store={o}><OutputPanel onAsk={onAsk} /></OutputProvider>);
      const asks = screen.getAllByRole('button', { name: 'Ask chat' });
      expect(asks).toHaveLength(1);
      expect(screen.getAllByRole('listitem')[2]).toContainElement(asks[0]!);
      fireEvent.click(asks[0]!);
      expect(onAsk).toHaveBeenCalledWith(line);
    });

    it('Ask chat is held, saying why, while the chat cannot take it; without onAsk there is none', () => {
      const o = createOutputStore(null); o.log(line, 'error');
      const { rerender } = render(<OutputProvider store={o}><OutputPanel onAsk={() => {}} askBlocked="The chat is busy: answer or stop it first" /></OutputProvider>);
      const ask = screen.getByRole('button', { name: 'Ask chat' });
      expect(ask).toBeDisabled();
      expect(ask).toHaveAttribute('title', 'The chat is busy: answer or stop it first');
      rerender(<OutputProvider store={o}><OutputPanel /></OutputProvider>);
      expect(screen.queryByRole('button', { name: 'Ask chat' })).toBeNull();
    });
  });
});
