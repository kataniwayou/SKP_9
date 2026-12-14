import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect } from '../fixtures';
import { promAt } from '../prom';

// Regression 30 (user, 2026-12-14): "plan ui inhead e2e regression tests with real workflows and verify by prometheus and
// playwright". The Metrics overlay on the real running workflows, read only: what the chips and the Metrics tab show
// (Playwright) against what Prometheus holds (e2e/prom.ts, the spec's §4.4 queries at the app's own poll moment), while
// tools/simulate-endless-feed.py keeps the chain busy (npm run e2e:metrics). Nothing here writes; the only fakes are M4's
// page.route answers for a failing or empty Prometheus.
// Evidence: test-results/regression-30-evidence.json. Live only (ACTO_E2E_LIVE=1).
// Plan: docs/superpowers/plans/2026-12-14-acto-metrics-e2e.md. Spec: docs/superpowers/specs/2026-12-14-acto-metrics-overlay-design.md.

test.skip(process.env.ACTO_E2E_LIVE !== '1', 'the live run: set ACTO_E2E_LIVE=1');
test.use({ actionTimeout: 60_000 });
test.describe.configure({ mode: 'serial' });

const evidence: Record<string, unknown> = {};
const writeEvidence = () => {
  const dir = resolve(process.cwd(), 'test-results');
  mkdirSync(dir, { recursive: true });
  writeFileSync(resolve(dir, 'regression-30-evidence.json'), JSON.stringify(evidence, null, 2));
};

test('30 · M0 the /prom/ route answers as nginx does', async ({ baseURL }) => {
  const r = (p: string, init?: RequestInit) => fetch(`${baseURL}${p}`, init);
  expect((await r('/prom/-/ready')).status).toBe(200);
  const q = await r('/prom/api/v1/query?query=' + encodeURIComponent('count(pipeline_messages_consumed_total)'));
  expect(q.status).toBe(200);
  expect(((await q.json()) as { status: string }).status).toBe('success');
  expect((await r('/prom/api/v1/query_range?query=up&start=0&end=60&step=30')).status).toBe(200);
  expect((await r('/prom/api/v1/labels')).status).toBe(404);
  expect((await r('/prom/-/ready', { method: 'POST' })).status).toBe(405);
  expect((await promAt('count(pipeline_messages_consumed_total)', Date.now() / 1000)).length).toBe(1);
  evidence.m0 = { ok: true };
  writeEvidence();
});
