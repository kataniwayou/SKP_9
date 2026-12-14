import { describe, expect, it } from 'vitest';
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
