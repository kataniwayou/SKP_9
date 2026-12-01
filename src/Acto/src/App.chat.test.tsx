import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';
import type { ApiResult } from './api/client';
import { boardApi } from './board/testApi';
import { liveStub } from './test/liveStub';
import { memoryStorage } from './test/memoryStorage';
import { chatPanel, chatSettled, say, scriptedAi, sendChat, toolCall } from './test/scriptedAi';

describe('App chat: storage and loading', () => {
  it('a browser that blocks site data: the board and the chat render, and a message still goes to the model (Must 1)', async () => {
    const own = Object.getOwnPropertyDescriptor(window, 'localStorage');
    Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('blocked', 'SecurityError'); } });
    try {
      const aiFetch = scriptedAi([say('hello')]);
      render(<App api={boardApi()} live={liveStub()} storage={null} session={null} aiFetch={aiFetch as unknown as typeof fetch} />);
      expect(await screen.findByTestId('rf__node-wf:daily')).toBeInTheDocument();
      expect(await screen.findByText('Board loaded: 2 workflows')).toBeInTheDocument();
      await sendChat('hi');
      expect(await chatPanel().findByText('hello')).toBeInTheDocument();
      await chatSettled();
      expect(aiFetch.mock.calls.map((c) => c[0])).toContain('/ai/chat/completions');
    } finally {
      if (own) Object.defineProperty(window, 'localStorage', own);
      else delete (window as { localStorage?: Storage }).localStorage;
    }
  });

  it('the chat waits for the board: the box and a restored question stay closed until the board has loaded (S1)', async () => {
    const api = boardApi();
    const list = api.listWorkflows;
    let release: () => void = () => {};
    api.listWorkflows = (() => new Promise<ApiResult<never>>((res) => { release = () => res(list() as never); })) as typeof api.listWorkflows;
    const session = memoryStorage({ 'acto.chat': JSON.stringify({ entries: [], wire: [], question: { callId: 'c1', text: 'Stop hourly?', choices: ['Stop', 'Cancel'], pin: 'hourly' } }) });
    const aiFetch = scriptedAi();
    render(<App api={api} live={liveStub()} storage={memoryStorage()} session={session} aiFetch={aiFetch as unknown as typeof fetch} />);
    expect(await screen.findByText('Loading the board…', { selector: '.board-wait' })).toBeInTheDocument();
    await waitFor(() => expect(aiFetch).toHaveBeenCalledWith('/ai/config', expect.anything()));
    await Promise.resolve();
    expect(chatPanel().getByText('Loading the board…')).toBeInTheDocument();
    expect(chatPanel().getByRole('textbox', { name: 'Message' })).toBeDisabled();
    expect(chatPanel().getByRole('button', { name: 'Stop' })).toBeDisabled();
    expect(chatPanel().getByRole('button', { name: 'Cancel' })).toBeDisabled();
    release();
    expect(await screen.findByText('Board loaded: 2 workflows')).toBeInTheDocument();
    expect(await screen.findByTestId('rf__node-wf:hourly')).toBeInTheDocument();
    await waitFor(() => expect(chatPanel().getByRole('textbox', { name: 'Message' })).not.toBeDisabled());
    expect(chatPanel().getByRole('button', { name: 'Stop' })).not.toBeDisabled();
    expect(chatPanel().queryByText('Loading the board…')).toBeNull();
  });
});

describe('App: Output\'s Ask chat [user, 2026-12-01]', () => {
  it('a refused Save\'s red line goes to the chat as it would be pasted, the hidden chat is shown, and the fix waits for the user\'s approval', async () => {
    const api = boardApi();
    (api.applyModel as unknown as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true, value: { applied: false, results: [{ ok: false, table: 'steps', id: 'expand', status: 409, problem: { code: 'stale' } }] } });
    const aiFetch = scriptedAi([toolCall(0, 'c1', 'take_stored', {})]);
    render(<App api={api} live={liveStub()} storage={memoryStorage()} session={memoryStorage()} aiFetch={aiFetch as unknown as typeof fetch} />);
    expect(await screen.findByText('Board loaded: 2 workflows')).toBeInTheDocument();
    fireEvent.click(await screen.findByText('expand', { selector: '.sn' }));
    const inspector = within(document.querySelector('[data-panel="inspector"]') as HTMLElement);
    fireEvent.change(await inspector.findByDisplayValue('expand'), { target: { value: 'expand-2' } });
    fireEvent.click(screen.getByRole('button', { name: /^Save/ }));
    const log = document.querySelector('.log') as HTMLElement;
    await waitFor(() => expect(log.textContent).toContain('[id expand]'));
    const line = within(log).getAllByRole('listitem').find((r) => r.textContent!.includes('[id expand]'))!;
    const text = line.querySelector('.k-err')!.textContent!;
    expect(text).toMatch(/^Save refused · step expand-2 \S+ \[id expand\] — changed elsewhere since the board read it\. Fix: take the stored version/);

    fireEvent.click(screen.getByRole('button', { name: 'Hide chat' }));
    expect(document.querySelector('[data-panel="chat"]')).toHaveAttribute('hidden');
    fireEvent.click(within(line).getByRole('button', { name: 'Ask chat' }));
    expect(document.querySelector('[data-panel="chat"]')).not.toHaveAttribute('hidden');
    // the chat is asked with the line itself, and its take_stored waits on the user's buttons: the final approval
    expect(await chatPanel().findByRole('button', { name: 'Take stored' })).toBeInTheDocument();
    const sent = JSON.parse(String((aiFetch.mock.calls.find((c) => c[0] === '/ai/chat/completions')![1] as RequestInit).body)) as { messages: { role: string; content: string }[] };
    expect(sent.messages.at(-1)).toEqual({ role: 'user', content: text });
    expect(sent.messages[0]!.content).toMatch(/# Output failure lines/);
    expect(within(line).getByRole('button', { name: 'Ask chat' })).toBeDisabled();
  });
});
