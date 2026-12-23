import { execFileSync } from 'node:child_process';

// Straight to the database, under BaseApi: what a test asserts here is what Postgres holds, not what an endpoint says.
// Runs psql in the cluster's postgres pod (kubectl on PATH, namespace skp). Read-only queries only.

const NS = process.env.SKP_NAMESPACE ?? 'skp';
const POD = process.env.SKP_PG_POD ?? 'postgres-0';
const DB = process.env.SKP_PG_DB ?? 'stepsdb';

/** Rows of a read-only query, each a list of its columns as text (psql's unaligned, tuples-only output; NULL is ''). */
export function query(sql: string): string[][] {
  if (!/^\s*select\b/i.test(sql)) throw new Error('db.query runs SELECTs only');
  const out = execFileSync('kubectl', ['-n', NS, 'exec', POD, '--', 'psql', '-U', 'postgres', '-d', DB, '-AtF', '\t', '-c', sql], { encoding: 'utf8' });
  return out.split('\n').filter((l) => l.length > 0).map((l) => l.split('\t'));
}

const uuid = (s: string) => {
  if (!/^[0-9a-f-]{36}$/i.test(s)) throw new Error(`not a uuid: ${s}`);
  return s;
};

/** A step's stored links, by the step each leads into: its bend, or null when the row holds none. */
export function storedLinks(stepId: string): Record<string, { x: number; y: number } | null> {
  const rows = query(`select next_step_id, coalesce(bend_x::text, ''), coalesce(bend_y::text, '') from step_next_steps where step_id = '${uuid(stepId)}'`);
  return Object.fromEntries(rows.map(([to, x, y]) => [to!, x === '' || y === '' ? null : { x: Number(x), y: Number(y) }]));
}

/** A workflow's stored cache links, by cache: its bend, or null when the row holds none. */
export function storedCacheLinks(workflowId: string): Record<string, { x: number; y: number } | null> {
  const rows = query(`select cache_id, coalesce(bend_x::text, ''), coalesce(bend_y::text, '') from workflow_caches where workflow_id = '${uuid(workflowId)}'`);
  return Object.fromEntries(rows.map(([c, x, y]) => [c!, x === '' || y === '' ? null : { x: Number(x), y: Number(y) }]));
}

/** A workflow's stored entry arrows, by entry step: its bend, or null when the row holds none. */
export function storedEntryLinks(workflowId: string): Record<string, { x: number; y: number } | null> {
  const rows = query(`select step_id, coalesce(bend_x::text, ''), coalesce(bend_y::text, '') from workflow_entry_steps where workflow_id = '${uuid(workflowId)}'`);
  return Object.fromEntries(rows.map(([s, x, y]) => [s!, x === '' || y === '' ? null : { x: Number(x), y: Number(y) }]));
}
