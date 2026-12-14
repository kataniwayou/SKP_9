import { describe, expect, it } from 'vitest';
import { applyEnvironment, fetchEnvironment, parseEnvironment } from './environment';

const answer = (status: number, body: string) => async () => new Response(body, { status });

describe('environment (ACTO_ENV, /env/config) [user, 2026-12-14]', () => {
  it('knows dev and prod only, in any case and with spaces', () => {
    expect(parseEnvironment({ env: 'dev' })).toBe('dev');
    expect(parseEnvironment({ env: ' PROD ' })).toBe('prod');
    expect(parseEnvironment({ env: '' })).toBeNull();
    expect(parseEnvironment({ env: 'staging' })).toBeNull();
    expect(parseEnvironment({})).toBeNull();
    expect(parseEnvironment(null)).toBeNull();
    expect(parseEnvironment('dev')).toBeNull();
  });
  it('reads the deployment from /env/config, and is none when the route is missing or broken', async () => {
    const seen: string[] = [];
    const ok = async (url: RequestInfo | URL) => { seen.push(String(url)); return new Response('{"env":"prod"}'); };
    expect(await fetchEnvironment(ok)).toBe('prod');
    expect(seen).toEqual(['/env/config']);
    expect(await fetchEnvironment(answer(404, 'not found'))).toBeNull();
    expect(await fetchEnvironment(answer(200, 'not json'))).toBeNull();
    expect(await fetchEnvironment(async () => { throw new Error('offline'); })).toBeNull();
  });
  it('marks the document so tokens.css tints the page, and clears the mark for none', () => {
    applyEnvironment('dev');
    expect(document.documentElement.dataset.env).toBe('dev');
    applyEnvironment(null);
    expect(document.documentElement.dataset.env).toBeUndefined();
  });
});
