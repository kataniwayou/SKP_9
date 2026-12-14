import { describe, expect, it } from 'vitest';
import { memoryStorage } from '../test/memoryStorage';
import { DEFAULT_LAYERS, readLayers, writeLayers } from './layers';

describe('layers', () => {
  it('reads the default from an empty or missing storage', () => {
    expect(readLayers(memoryStorage())).toEqual(DEFAULT_LAYERS);
    expect(readLayers(null)).toEqual({ metrics: false, intervalS: 15 });
  });

  it('falls back on junk and on a bad interval', () => {
    expect(readLayers(memoryStorage({ 'acto.layers': 'not json' }))).toEqual(DEFAULT_LAYERS);
    expect(readLayers(memoryStorage({ 'acto.layers': '{"metrics":true,"intervalS":7}' }))).toEqual({ metrics: true, intervalS: 15 });
    expect(readLayers(memoryStorage({ 'acto.layers': '{"metrics":"yes","intervalS":5}' }))).toEqual({ metrics: false, intervalS: 5 });
  });

  it('round-trips', () => {
    const st = memoryStorage();
    writeLayers(st, { metrics: true, intervalS: 60 });
    expect(readLayers(st)).toEqual({ metrics: true, intervalS: 60 });
  });

  it('ignores a storage that refuses', () => {
    const throwing = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } } as unknown as Storage;
    expect(readLayers(throwing)).toEqual(DEFAULT_LAYERS);
    expect(() => writeLayers(throwing, DEFAULT_LAYERS)).not.toThrow();
  });
});
