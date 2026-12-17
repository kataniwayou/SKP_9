import { useEffect, useMemo, useRef, useState } from 'react';
import type { Id } from '../model/graph';
import type { menuRows, ShowCounts } from '../board/visible';
import { escapeBelongsElsewhere } from './escape';
import { Count, I_CHEVRON, Icon } from './icons';

type Rows = ReturnType<typeof menuRows>;

export interface ShowMenuProps {
  /** The rows, or how to make them: a function is called only while the menu is open (with 50+ workflows they cost). */
  rows: Rows | (() => Rows);
  /** The button's counts while the menu is closed; derived from the rows when not given. */
  counts?: ShowCounts;
  /** Orphan schemas, always shown in red on the button. */
  orphans: number;
  /** The state is the default one: the button is filled otherwise. */
  isDefault: boolean;
  onWorkflows(ids: string[], show: boolean): void;
  onSchemas(ids: Id[], show: boolean): void;
  onCaches(ids: Id[], show: boolean): void;
  /** The hue a workflow's triangle has on the board; undefined = the plain triangle. */
  hue?: (id: string) => string | undefined;
}

const ICON_SHOW = 'M2 8s2.3-4.5 6-4.5S14 8 14 8s-2.3 4.5-6 4.5S2 8 2 8z';
const WF_GROUPS = [['running', 'Running'], ['stopped', 'Stopped'], ['none', 'No workflow']] as const;
const SC_GROUPS = [['orphan', 'Orphan'], ['held', 'Held'], ['wired', 'Wired']] as const;
const EMPTY: Rows = { workflows: [], caches: [], schemas: [] };
const steps = (n: number) => `${n} step${n === 1 ? '' : 's'}`;

/** A group's tick: on when every row is, indeterminate when some are; a click ticks all, or unticks all when all were. */
function GroupTick({ label, ids, on, count, act, extra }: { label: string; ids: string[]; on: number; count?: string; act(show: boolean): void; extra?: React.ReactNode }) {
  const ref = useRef<HTMLInputElement>(null);
  const mixed = on > 0 && on < ids.length;
  useEffect(() => { if (ref.current) ref.current.indeterminate = mixed; }, [mixed]);
  return (
    <label className="sm-grp">
      <input ref={ref} type="checkbox" aria-label={label} checked={on === ids.length} onChange={() => act(on !== ids.length)} />
      <span>{label}</span>{extra}
      <span className="c">{count ?? `${on}/${ids.length}`}</span>
    </label>
  );
}

/** The Show menu, in the top bar before Board only: what the board draws, as ticks on workflows and schemas [spec rules 1-3]. */
export function ShowMenu({ rows: given, counts, orphans, isDefault, onWorkflows, onSchemas, onCaches, hue }: ShowMenuProps) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    // a press anywhere outside closes it, caught on the way down as Changes ▾ does: the board's pane stops a bubbling
    // mousedown, which left the menu open over a board click [user, 2026-12-17]
    const down = (e: PointerEvent) => { if (root.current && !root.current.contains(e.target as Node)) setOpen(false); };
    // Esc closes the open menu and goes no further (the board's Esc would clear the picks), unless it belongs to a field,
    // another popup or an open picker outside the menu
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || escapeBelongsElsewhere(e.target, root.current)) return;
      e.stopPropagation(); setOpen(false); btn.current?.focus();
    };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('pointerdown', down, true); document.removeEventListener('keydown', key, true); };
  }, [open]);

  const lazy = typeof given === 'function';
  const rows = useMemo<Rows>(() => (typeof given === 'function' ? (open || !counts ? given() : EMPTY) : given), [given, open, counts]);
  const real = rows.workflows.filter((w) => w.group !== 'none');
  const c: ShowCounts = lazy && counts ? counts : {
    workflows: real.length, workflowsShown: real.filter((w) => w.shown).length,
    anyHidden: rows.workflows.some((w) => !w.shown), schemasShown: rows.schemas.filter((s) => s.shown).length,
    cachesHidden: rows.caches.filter((x) => !x.shown).length,
  };
  const wfShown = c.workflowsShown;
  const anyHidden = c.anyHidden;
  const scShown = c.schemasShown;

  const m = q.trim().toLowerCase();
  const wfFound = rows.workflows.filter((w) => !m || w.name.toLowerCase().includes(m));
  const scFound = rows.schemas.filter((s) => !m || s.name.toLowerCase().includes(m));
  const caFound = rows.caches.filter((x) => !m || x.name.toLowerCase().includes(m));
  const caTicked = rows.caches.filter((x) => x.shown).length;

  return (
    <div className="show-wrap" ref={root}>
      <button ref={btn} type="button" className={`tb-b show-menu${isDefault ? '' : ' on'}`} aria-haspopup="dialog" aria-expanded={open}
        title="Choose what the board shows" onClick={() => setOpen((o) => !o)}>
        <svg className="tb-i" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><path d={ICON_SHOW} /><circle cx="8" cy="8" r="1.8" /></svg>
        Show
        {anyHidden && <Count className="show-n" title="workflows shown" n={`${wfShown}/${c.workflows}`} />}
        {c.cachesHidden > 0 && <Count className="show-n" title="caches hidden" n={`−${c.cachesHidden}`} />}
        {scShown > 0 && <Count className="show-n" title="schemas shown" n={scShown} />}
        {orphans > 0 && <Count className="schemas-n bad" title={`${orphans} orphan schema${orphans === 1 ? '' : 's'}`} n={orphans} />}
        <Icon d={I_CHEVRON} small />
      </button>
      {open && (
        <div className="show-pop" role="dialog" aria-label="What the board shows">
          <input type="search" className="show-q" placeholder="Find a workflow, cache or schema" aria-label="Find a workflow, cache or schema" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
          <div className="show-list">
            <div className="show-sec">
              <span>Workflows</span><span className="sp" />
              <span className="cnt">{wfShown} of {c.workflows}</span>
              <button type="button" className="link" aria-label="All workflows" onClick={() => onWorkflows(rows.workflows.map((w) => w.id), true)}>All</button>
              <button type="button" className="link" aria-label="No workflows" onClick={() => onWorkflows(rows.workflows.map((w) => w.id), false)}>None</button>
            </div>
            {wfFound.length === 0 && <div className="show-empty">No workflow matches.</div>}
            {WF_GROUPS.map(([g, title]) => {
              const list = wfFound.filter((w) => w.group === g);
              if (!list.length) return null;
              const ids = list.map((w) => w.id);
              return (
                <div key={g}>
                  <GroupTick label={title} ids={ids} on={list.filter((w) => w.shown).length} act={(s) => onWorkflows(ids, s)} />
                  {list.map((w) => (
                    <label key={w.id} className="show-it">
                      <input type="checkbox" aria-label={w.name} checked={w.shown} onChange={() => onWorkflows([w.id], !w.shown)} />
                      {w.group === 'none' ? <span className="sw" /> : (
                        <svg className="sw tri" viewBox="0 0 12 12" aria-hidden="true">
                          <path d="M2 1.5 L10.5 6 L2 10.5 Z" fill="none" stroke={hue?.(w.id) ?? 'currentColor'} strokeWidth="1.3" strokeLinejoin="round" />
                        </svg>
                      )}
                      <span className="nm">{w.name}</span>
                      {w.group === 'running' && <span className="dotrun" title="running" />}
                      <small>{steps(w.steps)}</small>
                    </label>
                  ))}
                </div>
              );
            })}
            <div className="show-sec">
              <span>Caches</span><span className="sp" />
              <span className="cnt">{caTicked} of {rows.caches.length}</span>
              <button type="button" className="link" aria-label="All caches" onClick={() => onCaches(rows.caches.map((x) => x.id), true)}>All</button>
              <button type="button" className="link" aria-label="No caches" onClick={() => onCaches(rows.caches.map((x) => x.id), false)}>None</button>
            </div>
            {caFound.length === 0 && <div className="show-empty">{rows.caches.length === 0 ? 'No cache on the board.' : 'No cache matches.'}</div>}
            {caFound.length > 0 && (
              <GroupTick label="Caches" ids={caFound.map((x) => x.id)} on={caFound.filter((x) => x.shown).length}
                act={(s) => onCaches(caFound.map((x) => x.id), s)} />
            )}
            {caFound.map((x) => (
              <label key={x.id} className={`show-it${x.blocked ? ' blocked' : ''}`}
                title={x.blocked ? `ticked, but not drawn: ${x.where === 'no workflow' ? 'steps in no workflow are hidden' : 'every workflow listing it is hidden'}` : x.where}>
                <input type="checkbox" aria-label={x.name} checked={x.shown} onChange={() => onCaches([x.id], !x.shown)} />
                <svg className="sw" viewBox="0 0 12 12" aria-hidden="true">
                  <ellipse cx="6" cy="3" rx="4.5" ry="1.6" fill="none" stroke="currentColor" strokeWidth="1.2" />
                  <path d="M1.5 3v6c0 .9 2 1.6 4.5 1.6s4.5-.7 4.5-1.6V3" fill="none" stroke="currentColor" strokeWidth="1.2" />
                </svg>
                <span className="nm">{x.name}</span>
                <small className="where">{x.blocked ? 'workflow hidden' : x.where}</small>
              </label>
            ))}
            <div className="show-sec">
              <span>Schemas</span><span className="sp" />
              <span className="cnt">{scShown > 0 ? `${scShown} of ${rows.schemas.length}` : 'off'}</span>
              <button type="button" className="link" aria-label="All schemas" onClick={() => onSchemas(rows.schemas.map((s) => s.id), true)}>All</button>
              <button type="button" className="link" aria-label="No schemas" onClick={() => onSchemas(rows.schemas.map((s) => s.id), false)}>None</button>
            </div>
            {scFound.length === 0 && <div className="show-empty">No schema matches.</div>}
            {SC_GROUPS.map(([g, title]) => {
              const list = scFound.filter((s) => s.group === g);
              if (!list.length) return null;
              const ids = list.map((s) => s.id);
              return (
                <div key={g}>
                  <GroupTick label={title} ids={ids} on={list.filter((s) => s.shown).length} act={(s) => onSchemas(ids, s)}
                    extra={g === 'orphan' ? <span className="schemas-n n bad">{ids.length}</span> : null} />
                  {list.map((s) => (
                    <label key={s.id} className="show-it" title={s.where}>
                      <input type="checkbox" aria-label={`${s.name} ${s.version}`} checked={s.shown} onChange={() => onSchemas([s.id], !s.shown)} />
                      <span className="sq" />
                      <span className="nm">{s.name} <small>{s.version}</small></span>
                      <small className="where">{s.where}</small>
                    </label>
                  ))}
                </div>
              );
            })}
          </div>
          <div className="show-foot">A view only: the draft, Push and Pull still cover everything. A cache shows only while its tick is on and a workflow listing it is shown. Wired schemas show only while one of their steps is shown.</div>
        </div>
      )}
    </div>
  );
}
