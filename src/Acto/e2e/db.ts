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
