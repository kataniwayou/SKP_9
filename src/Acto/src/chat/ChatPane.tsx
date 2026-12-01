import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { ChatEntry, ChatState } from './chatStore';
import { readHistory, stepHistory, withSent, writeHistory } from './history';
import { NOT_CONFIGURED } from './kimi';
import { StatusLine } from './StatusLine';
import './chat.css';
import { HideButton } from '../shell/HideButton';

export interface ChatStatus { seconds: number; prompt: number; tokens: number; activity: string }

export interface ChatPaneProps {
  chat: ChatState;
  onSend(text: string): void;
  onAnswer(choice: string): void;
  onStop(): void;
  onNewChat(): void;
  /** What the model is doing, while a request runs; null when none runs here. */
  status: ChatStatus | null;
  /** Whether the model has a key on the server: null while that is not known yet. */
  configured: boolean | null;
  /** False while the board is still loading: nothing can be sent or answered until every workflow is in. */
  ready?: boolean;
  /** Where the sent messages are kept (the page's localStorage); null or absent: only while the pane is open. */
  storage?: Storage | null;
}

function Entry({ entry }: { entry: ChatEntry }) {
  switch (entry.kind) {
    case 'user': return <div className="chat-e chat-user msg me">{entry.text}</div>;
    case 'model': return <div className="chat-e chat-model msg ai">{entry.text}</div>;
    case 'action': return <div className={entry.ok ? 'chat-e chat-action' : 'chat-e chat-action err'}>{entry.text}</div>;
    case 'output':
      return <div className={entry.level === 'error' ? 'chat-e chat-output err' : 'chat-e chat-output'} data-level={entry.level}><b>{entry.name}</b> {entry.text}</div>;
    case 'problems':
      return <div className="chat-e chat-problems err" role="list" aria-label="Problems">{entry.lines.map((l, i) => <div key={i} role="listitem">{l}</div>)}</div>;
    case 'note': return <div className={entry.level === 'error' ? 'chat-e chat-note err' : 'chat-e chat-note'} data-level={entry.level}>{entry.text}</div>;
  }
}

/** Within this many pixels of its end a log counts as read to the end. */
const NEAR_END = 24;

/** Two Ctrl+C presses within this many ms stop the answer (as in Claude Code). */
export const INTERRUPT_WINDOW_MS = 1000;

/**
 * Ctrl/Cmd+C that is not a copy: no Shift or Alt, and no text selected (in the page, or in the field the key was pressed in).
 * With text selected it is the browser's copy, and does not count.
 */
export function interruptPress(e: globalThis.KeyboardEvent): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'c') return false;
  const t = e.target as HTMLInputElement | HTMLTextAreaElement | null;
  if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT') && t.selectionStart !== t.selectionEnd) return false;
  return (window.getSelection()?.toString() ?? '') === '';
}

/**
 * The Chat pane (WorkflowStudio's, 2026-10-23): the conversation, the model's question as one button per choice, what
 * it is doing while it works, a box to write in; the header has New chat, and Stop only while it answers (Acto, spec
 * §11). It shows the store and calls back; the agent loop is not here.
 * In the box ↑ on the first line and ↓ on the last walk what was sent before (2026-10-24, as in Claude Code), ↓ past the
 * newest giving back what was being written.
 */
export function ChatPane({ chat, onSend, onAnswer, onStop, onNewChat, status, configured, ready = true, storage = null }: ChatPaneProps) {
  const [text, setText] = useState('');
  const [log, setLog] = useState<HTMLDivElement | null>(null);
  // follows the end while the user is there; a user who scrolled up to read is left where they are
  const following = useRef(true);
  useEffect(() => {
    if (log && following.current) log.scrollTop = log.scrollHeight;
  }, [log, chat.entries, chat.question, chat.busy]);
  // Ctrl+C twice within a second stops the answer, from anywhere on the page [user, 2026-12-01: "same as Claude Code"]; a
  // Ctrl+C with text selected is a copy and leaves the count alone
  const lastPress = useRef<number | null>(null);
  useEffect(() => {
    if (!chat.busy) { lastPress.current = null; return; }
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (!interruptPress(e)) return;
      const now = Date.now();
      if (lastPress.current !== null && now - lastPress.current <= INTERRUPT_WINDOW_MS) {
        lastPress.current = null;
        e.preventDefault();
        onStop();
      } else lastPress.current = now;
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [chat.busy, onStop]);
  const blocked = configured === false;
  // the tools act on the board: a message or an answer before every workflow is in would find half of it
  const closed = blocked || !ready;
  // the sent messages, the one the box shows (null: the user's own draft, kept aside while they walk back)
  const [history, setHistory] = useState(() => readHistory(storage));
  const [at, setAt] = useState<number | null>(null);
  const draft = useRef('');
  const input = useRef<HTMLTextAreaElement>(null);
  const [recalled, setRecalled] = useState(0);
  // a recalled message is shown with the caret at its end
  useLayoutEffect(() => {
    const el = input.current;
    if (recalled > 0 && el) el.setSelectionRange(el.value.length, el.value.length);
  }, [recalled]);

  const send = () => {
    const t = text.trim();
    if (t === '' || chat.busy || closed) return;
    const next = withSent(history, t);
    setHistory(next);
    writeHistory(next, storage);
    setAt(null);
    draft.current = '';
    setText('');
    following.current = true;
    onSend(t);
  };
  const recall = (e: KeyboardEvent<HTMLTextAreaElement>, by: -1 | 1): void => {
    const el = e.currentTarget;
    if (el.selectionStart !== el.selectionEnd) return;
    // only from the first line up, or the last line down: elsewhere the arrow moves the caret between lines
    if (by === -1 ? text.slice(0, el.selectionStart).includes('\n') : text.slice(el.selectionEnd).includes('\n')) return;
    const step = stepHistory(history.length, at, by);
    if (!step) return;
    e.preventDefault();
    if (at === null) draft.current = text;
    setAt(step.at);
    setText(step.at === null ? draft.current : history[step.at]!);
    setRecalled((n) => n + 1);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); return; }
    if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) recall(e, e.key === 'ArrowUp' ? -1 : 1);
  };

  return (
    <div className="chat" data-pane="chat">
      <div className="ph" role="toolbar" aria-label="Chat">
        <span>Chat</span>
        <span className="sp" />
        <button type="button" className="pbtn" title="Forget this conversation and start again" onClick={onNewChat}>New chat</button>
        {chat.busy && <button type="button" className="pbtn" title="Stop the answer; what was done stays" onClick={onStop}>Stop</button>}
        <HideButton />
      </div>
      <div
        ref={setLog}
        className="pb chat-log"
        role="log"
        aria-label="Chat"
        onScroll={(e) => { const el = e.currentTarget; following.current = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_END; }}
      >
        {chat.entries.length === 0 && !blocked && <p className="none chat-empty">Ask for a change to a workflow, and watch it happen on the board.</p>}
        {chat.entries.map((e, i) => <Entry key={i} entry={e} />)}
        {blocked && <div className="chat-e chat-note err" data-level="error">{NOT_CONFIGURED}</div>}
        {!ready && !blocked && <div className="chat-e chat-note" data-level="info">Loading the board…</div>}
        {chat.question && (
          <div className="chat-question" role="group" aria-label="Question">
            <div className="chat-q-text">{chat.question.text}</div>
            {chat.question.warnings?.map((w, i) => <div key={i} className="chat-q-warn">{w}</div>)}
            <div className="chat-choices">
              {chat.question.choices.map((c) => <button key={c} type="button" className="pbtn" disabled={!ready} onClick={() => onAnswer(c)}>{c}</button>)}
            </div>
          </div>
        )}
      </div>
      {chat.busy && status && (
        <div className="chat-busy">
          <StatusLine seconds={status.seconds} prompt={status.prompt} tokens={status.tokens} activity={status.activity} />
        </div>
      )}
      <div className="ask">
        <textarea
          ref={input}
          className="chat-input"
          aria-label="Message"
          rows={1}
          placeholder={chat.busy ? 'Working…' : 'Ask about or change a workflow…'}
          value={text}
          disabled={chat.busy || closed}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
        />
        <button type="button" disabled={chat.busy || closed} onClick={send}>Send</button>
      </div>
    </div>
  );
}
