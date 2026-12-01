import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useOutputState, type Level } from './outputStore';
import { ID_MARK } from './failure';
import { HideButton } from '../shell/HideButton';

const KIND: Record<Level, string> = { info: '', ok: 'k-ok', warn: 'k-warn', error: 'k-err' };

/**
 * An entity id in a line, collapsed to its start; a click shows it whole [user, 2026-12-01: "the id is a must for the user
 * too, but you can collapse it"]. The whole id stays in the text, so a copied line carries it.
 */
function OutputId({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen((o) => !o);
  return (
    <span className={`oid${open ? ' open' : ''}`} role="button" tabIndex={0} aria-expanded={open}
      title={open ? 'Collapse the id' : `Show the whole id (${id})`}
      onClick={toggle} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}>{id}</span>
  );
}

/** A line's text with each `[id …]` collapsed. */
function withIds(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(ID_MARK)) {
    out.push(text.slice(at, m.index), '[id ', <OutputId key={m.index} id={m[1]!} />, ']');
    at = m.index + m[0].length;
  }
  out.push(text.slice(at));
  return out;
}

export interface OutputPanelProps {
  /** Ask chat on a red line [user, 2026-12-01]: sends the line to the chat as it would be pasted. Absent: no button. */
  onAsk?: (text: string) => void;
  /** Why Ask chat cannot send now (the chat is busy, or the board is loading); null when it can. */
  askBlocked?: string | null;
}

export function OutputPanel({ onAsk, askBlocked = null }: OutputPanelProps = {}) {
  const { lines, newestFirst, store } = useOutputState();
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = body.current;
    if (el && !newestFirst) el.scrollTop = el.scrollHeight;
  }, [lines, newestFirst]);
  const shown = newestFirst ? [...lines].reverse() : lines;
  const count = lines.length === 0 ? '' : lines.length === 1 ? '1 message' : `${lines.length} messages`;
  return (
    <>
      <div className="ph">
        <span>Output</span>
        <span className="cnt">{count}</span>
        <span className="sp" />
        <span className="seg2">
          <button type="button" className={`pbtn${newestFirst ? '' : ' on'}`} aria-pressed={!newestFirst}
            onClick={() => store.setNewestFirst(false)}>Newest last</button>
          <button type="button" className={`pbtn${newestFirst ? ' on' : ''}`} aria-pressed={newestFirst}
            onClick={() => store.setNewestFirst(true)}>Newest first</button>
        </span>
        <button type="button" className="pbtn" onClick={() => store.clear()}>Clear all</button>
        <HideButton />
      </div>
      <div className="pb log" ref={body}>
        {lines.length === 0 ? <p className="none">No messages.</p> : (
          <div role="list">
            {shown.map((l, i) => (
              <div className="row" role="listitem" key={newestFirst ? lines.length - i : i}>
                <time>{l.at}</time><span className={KIND[l.level]}>{withIds(l.text)}</span>
                {onAsk && l.level === 'error' && (
                  <button type="button" className="ask" disabled={askBlocked !== null}
                    title={askBlocked ?? 'Send this line to the chat, to resolve it'} onClick={() => onAsk(l.text)}>Ask chat</button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
