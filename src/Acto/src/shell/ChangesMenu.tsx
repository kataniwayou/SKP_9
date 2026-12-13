import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ChangeLine } from '../design/changeLines';

const MARK = { new: '+', changed: '~', deleted: '−' } as const;
const SECTIONS = [
  ['workflow', 'Changes the workflows', ''],
  ['layout', 'Layout only', "doesn't change what runs"],
] as const;

/**
 * Whether an Esc pressed at `target` is for something other than the list: a text field, another popup, or an open
 * picker outside it. The list listens in the capture phase, so without this it would take their Esc before they see it.
 */
function escapeBelongsElsewhere(target: EventTarget | null, list: HTMLElement | null): boolean {
  if (!(target instanceof Element) || list?.contains(target)) return false;
  const tag = target.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (target as HTMLElement).isContentEditable) return true;
  return target.closest('[role="dialog"], [role="listbox"], [role="menu"], [aria-expanded="true"]') !== null;
}

export interface ChangesMenuProps {
  /** How many rows are unsaved (Push's count); the caret is off at 0. */
  count: number;
  /** Whether Push is lit: the caret takes the same colour, as one button. */
  lit: boolean;
  /** The Push button, the left half of the one unit. */
  children: ReactNode;
  /** The lines, made only while the menu is open. */
  lines: () => ChangeLine[];
  /** A workflow's name, for an assignment's line. */
  workflowName: (id: string) => string | undefined;
  /** Opens the line's row on the board; a deleted row has no button. */
  onOpen: (line: ChangeLine) => void;
}

/**
 * Push and its ▾ as one unit [user, 2026-12-13]: the caret opens every unsaved row in short, read-only, in two sections:
 * what changes the workflows, and what only places rows on the board. A line opens its row.
 */
export function ChangesMenu({ count, lit, children, lines, workflowName, onOpen }: ChangesMenuProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);

  useEffect(() => { if (count === 0) setOpen(false); }, [count]);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (root.current && !root.current.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || escapeBelongsElsewhere(e.target, root.current)) return;
      e.stopPropagation(); setOpen(false); btn.current?.focus();
    };
    // captured: the board's pan handler stops a press on the pane before it bubbles to the document
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('pointerdown', down, true); document.removeEventListener('keydown', key, true); };
  }, [open]);

  const list = open ? lines() : [];
  const wf = list.filter((l) => l.effect === 'workflow').length;
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
  return (
    <div className="show-wrap push-split" ref={root}>
      {children}
      <button ref={btn} type="button" className={`pbtn changes-menu${lit ? ' primary' : ''}`} aria-haspopup="dialog" aria-expanded={open}
        aria-label="List the unsaved changes" disabled={count === 0} title={count === 0 ? 'Nothing to push' : 'What the next Push sends'}
        onClick={() => setOpen((o) => !o)}>
        <span className="show-car" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="show-pop changes-pop" role="dialog" aria-label="Unsaved changes">
          <div className="chg-head">{plural(list.length, 'unsaved row')} · {plural(wf, 'workflow change')} · {list.length - wf} layout only</div>
          <div className="show-list">
            {SECTIONS.map(([effect, title, note]) => {
              const sec = list.filter((l) => l.effect === effect);
              if (!sec.length) return null;
              return (
                <div key={effect} className={`chg-sec ${effect}`} data-effect={effect}>
                  <div className="show-sec"><span>{title}</span>{note && <small className="note">{note}</small>}<span className="sp" /><span className="cnt">{sec.length}</span></div>
                  {sec.map((l) => {
                    const where = l.kind === 'assignment' && l.workflowIds?.length
                      ? ` @ ${l.workflowIds.map((w) => workflowName(w) ?? w).join(', ')}` : '';
                    const what = l.effect === 'layout' ? l.layout.join(', ')
                      : l.op === 'deleted' ? 'deleted'
                      : l.op === 'new' ? ['new', ...l.fields].join(', ')
                      : l.fields.join(', ') || 'changed';
                    const also = l.effect === 'workflow' && l.layout.length ? `also ${l.layout.join(', ')}` : '';
                    const body = (
                      <>
                        <span className={`chg-op ${l.effect === 'layout' ? 'layout' : l.op}`} aria-hidden="true">{l.effect === 'layout' ? '↔' : MARK[l.op]}</span>
                        <small className="chg-kind">{l.kind}</small>
                        <span className="nm">{l.name}{where} <small>{l.version}</small></span>
                        <small className="what" title={also ? `${what} · ${also}` : what}>{what}{also && <span className="also"> · {also}</span>}</small>
                      </>
                    );
                    return l.op === 'deleted'
                      ? <div key={l.key} className="show-it chg-it gone" data-key={l.key}>{body}</div>
                      : <button key={l.key} type="button" className="show-it chg-it" data-key={l.key} onClick={() => { setOpen(false); onOpen(l); }}>{body}</button>;
                  })}
                </div>
              );
            })}
          </div>
          <div className="show-foot">The next Push sends them all. Layout only moves cards and bends lines: no workflow runs differently. A line opens its row.</div>
        </div>
      )}
    </div>
  );
}
