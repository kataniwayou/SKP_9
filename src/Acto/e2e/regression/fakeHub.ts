import type { Page, WebSocketRoute } from '@playwright/test';

// The fake liveness hub the regression specs use where the hub has to say something the cluster is not doing (25, 26).
// The GET endpoints a Pull reads (/orchestration/live, /processors/liveness) are never faked: they are always the real BaseAPI.

const SEP = '\x1e';

export interface HubProcessor { processorId: string; live: boolean; healthy: number; replicas: number; reason: string | null }
export interface HubSnapshot { sequence: number; known: boolean; runningWorkflowIds: string[]; processors: HubProcessor[] }

/**
 * A SignalR liveness hub that answers the handshake and every Snapshot() with `snapshot` and then says nothing more but pings:
 * a hub whose picture is stale. Acto stays connected to it, so its fallback poll does not run.
 */
export async function staleHub(page: Page, snapshot: HubSnapshot) {
  await page.routeWebSocket('**/api/hubs/liveness', (ws: WebSocketRoute) => {
    const ping = setInterval(() => { try { ws.send(`{"type":6}${SEP}`); } catch { clearInterval(ping); } }, 10_000);
    ws.onClose(() => clearInterval(ping));
    ws.onMessage((message) => {
      for (const part of String(message).split(SEP).filter((p) => p.trim() !== '')) {
        const m = JSON.parse(part) as { protocol?: string; type?: number; target?: string; invocationId?: string };
        if (m.protocol !== undefined) { ws.send(`{}${SEP}`); continue; }
        if (m.type === 1 && m.target === 'Snapshot') ws.send(JSON.stringify({ type: 3, invocationId: m.invocationId, result: snapshot }) + SEP);
      }
    });
  });
}
