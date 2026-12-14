// Which deployment this Acto serves [user, 2026-12-14]: dev or prod, from the pod's ACTO_ENV, which nginx reports at
// /env/config (nginx.conf). It tints the page behind the panels (tokens.css, html[data-env]) and labels the logo.
// Anything else, or no answer (the Vite dev server has no such route), is none: today's look, no label.

export type Environment = 'dev' | 'prod';

const KNOWN: readonly Environment[] = ['dev', 'prod'];

/** The environment named by a /env/config body, or null. */
export function parseEnvironment(body: unknown): Environment | null {
  if (!body || typeof body !== 'object') return null;
  const env = (body as { env?: unknown }).env;
  if (typeof env !== 'string') return null;
  const name = env.trim().toLowerCase();
  return (KNOWN as readonly string[]).includes(name) ? (name as Environment) : null;
}

/** Asks nginx; any failure is null, so a missing route never breaks the page. */
export async function fetchEnvironment(fetchFn: typeof fetch = fetch): Promise<Environment | null> {
  try {
    const res = await fetchFn('/env/config');
    if (!res.ok) return null;
    return parseEnvironment(await res.json());
  } catch {
    return null;
  }
}

/** Marks the document for tokens.css; null removes the mark. */
export function applyEnvironment(env: Environment | null, doc: Document = document): void {
  if (env) doc.documentElement.dataset.env = env;
  else delete doc.documentElement.dataset.env;
}
