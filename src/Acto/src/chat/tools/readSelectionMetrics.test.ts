import { describe, expect, it, vi } from 'vitest';
import { call, done, setup } from './testContext';

// read_selection tells the chat what the Inspector shows: Metrics under Processor by the same rule (Metrics overlay §6.1).
describe('read_selection and the Metrics tab', () => {
  it('lists Metrics under Processor while the overlay is on and the processor has a chip', async () => {
    const { ctx } = setup();
    ctx.metricsOn = (id) => id === 'p1';
    done(await call(ctx, 'pick', { items: [{ kind: 'step', id: 'fetch' }] }));
    expect(JSON.parse(done(await call(ctx, 'read_selection')).result).inspector.underProcessor).toEqual(['Metrics']);
  });
  it('no Metrics with the overlay off (no answer) or no chip on the processor', async () => {
    const { ctx } = setup();
    done(await call(ctx, 'pick', { items: [{ kind: 'step', id: 'fetch' }] }));
    expect(JSON.parse(done(await call(ctx, 'read_selection')).result).inspector.underProcessor).toEqual([]);
    ctx.metricsOn = () => false;
    expect(JSON.parse(done(await call(ctx, 'read_selection')).result).inspector.underProcessor).toEqual([]);
  });
});

describe('list_caches is the board and the store together', () => {
  it('lists a cache the board has not pushed, the board\'s name of a renamed one, and an unpushed delete', async () => {
    const { ctx, api, store } = setup();
    const [kept] = Object.values(store.state().caches);
    api.listCaches = vi.fn().mockResolvedValue({ ok: true, value: [
      { id: kept!.id, name: kept!.name, version: kept!.version, root: kept!.root },
      { id: 'elsewhere', name: 'made-elsewhere', version: '1.0.0', root: 'r9' },
    ] });
    await call(ctx, 'add_cache', { name: 'draft', root: 'r-draft' });
    await call(ctx, 'set_field', { kind: 'cache', id: kept!.id, field: 'name', value: 'renamed' });
    const list = async () => JSON.parse(done(await call(ctx, 'list_caches')).result) as Record<string, unknown>[];
    let rows = await list();
    expect(rows).toHaveLength(3);
    expect(rows.find((r) => r.name === 'draft')).toMatchObject({ root: 'r-draft', saved: false, on_board: true });
    expect(rows.find((r) => r.id === kept!.id)).toMatchObject({ name: 'renamed', saved: true, on_board: true });
    expect(rows.find((r) => r.id === 'elsewhere')).toMatchObject({ saved: true, on_board: false });
    // deleted on the board, not pushed: still stored, no longer on the board
    store.edit((b) => { const { [kept!.id]: _gone, ...caches } = b.caches; return { ...b, caches }; });
    rows = await list();
    expect(rows.find((r) => r.id === kept!.id)).toMatchObject({ saved: true, on_board: false });
  });
});
