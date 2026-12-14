import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// The chat's model (WorkflowStudio's, 2026-10-11): the model's base URL, id and key come from the dev environment, as
// nginx takes them from the pod's (KIMI_BASE_URL, KIMI_MODEL_ID, KIMI_API_KEY; never written anywhere). Without all
// three /ai is not proxied and Acto says the chat is not configured.
const { KIMI_API_KEY: aiKey, KIMI_BASE_URL: aiBaseUrl, KIMI_MODEL_ID: aiModel } = process.env;
const aiBase = aiKey && aiBaseUrl && aiModel ? new URL(aiBaseUrl) : null;
/** /ai/config, as nginx answers it: the model Acto sends. */
const aiConfig: Plugin = {
  name: 'skp-ai-config',
  configureServer(server) {
    server.middlewares.use('/ai/config', (_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.statusCode = aiBase ? 200 : 503;
      res.end(JSON.stringify(aiBase ? { model: aiModel } : { error: 'The chat is not configured' }));
    });
  },
};

// The Metrics overlay's Prometheus (2026-12-14), as nginx.conf's /prom/ route: only GET, and only the readiness probe and the
// instant/range query endpoints; any other path under /prom/ is 404, any other method 405 (the proxy below forwards the rest,
// /prom stripped). SKP_PROM points it elsewhere; by default the port-forward of tools/dev-up-after-restart.ps1.
const PROM = process.env.SKP_PROM ?? 'http://localhost:19090';
const PROM_PATHS = /^\/(-\/ready|api\/v1\/query|api\/v1\/query_range)(\?|$)/;
const promGate: Plugin = {
  name: 'skp-prom-gate',
  configureServer(server) {
    server.middlewares.use('/prom', (req, res, next) => {
      // connect strips the mount: req.url is the path after /prom
      if (!PROM_PATHS.test(req.url ?? '')) { res.statusCode = 404; res.end(); return; }
      if (req.method !== 'GET') { res.statusCode = 405; res.end(); return; }
      next();
    });
  },
};

// Acto is same-origin with BaseApi (BaseApi has no CORS policy). In dev the proxy points at
// the RealStack port-forward; in the cluster nginx does the same job. SKP_API points it at
// another BaseApi (e.g. a branch's BaseApi run locally) for the dev server and the e2e tests.
export default defineConfig({
  plugins: [react(), aiConfig, promGate],
  server: {
    port: 5174,
    // ws: the liveness hub (/api/hubs/liveness) is a WebSocket
    // ai: the chat's model (above): only what nginx lets through goes on with the key — POST /ai/chat/completions to
    // KIMI_BASE_URL/chat/completions (/ai/config is answered above); any other /ai path is not proxied, another method 404s
    proxy: {
      '/api': { target: process.env.SKP_API ?? 'http://localhost:18080', ws: true },
      '/prom/': { target: PROM, rewrite: (p: string) => p.replace(/^\/prom/, '') },
      ...(aiBase ? {
        '^/ai/chat/completions$': {
          target: aiBase.origin, changeOrigin: true,
          rewrite: (p: string) => p.replace(/^\/ai\//, `${aiBase.pathname.replace(/\/+$/, '')}/`),
          headers: { Authorization: `Bearer ${aiKey}` },
          bypass: (req) => (req.method === 'POST' ? undefined : false),
        },
      } : {}),
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
