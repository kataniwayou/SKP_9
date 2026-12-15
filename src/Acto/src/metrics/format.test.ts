import { describe, expect, it } from 'vitest'
import { chipNumber, duration, durationUp, exactNumber, rate, workTime } from './format'

describe('chipNumber', () => {
  const rows: Array<[number, string]> = [
    [0, '0'], [9999, '9999'], [10000, '10K'], [10049, '10K'], [12400, '12.4K'], [99999, '99.9K'],
    [100000, '100K'], [124500, '124K'], [999999, '999K'],
    [1000000, '1M'], [1290000, '1.2M'], [9999999, '9.9M'], [10000000, '10M'], [12345678, '12M'],
  ]
  it.each(rows)('%d -> %s', (n, s) => expect(chipNumber(n)).toBe(s))
})

describe('rate', () => {
  it('formats short and long', () => {
    expect(rate(9.8, true)).toBe('9.8/s')
    expect(rate(12400, true)).toBe('12.4K/s')
    expect(rate(0.1, false)).toBe('0.1/s')
    expect(rate(0, true)).toBe('0/s')
    // under 0.1/s the long form reads per minute, so a trigger every 10 s is not "0/s" (load test round 2, 12-14)
    expect(rate(0.0903, false)).toBe('5.4/min')
    expect(rate(0.001, false)).toBe('<0.1/min')
    expect(rate(0.0903, true)).toBe('0/s') // chips keep /s
    expect(rate(0, false)).toBe('0/s')
  })
})

describe('exactNumber', () => {
  it('uses comma separators', () => expect(exactNumber(12431)).toBe('12,431'))
})

describe('duration', () => {
  const rows: Array<[number, string]> = [
    [0, '0s'], [4.2, '4s'], [720, '12m'], [10000, '2h 46m'], [259200, '3d'], [Infinity, 'never'],
  ]
  it.each(rows)('%d -> %s', (n, s) => expect(duration(n)).toBe(s))
})

describe('durationUp (wait for a new message: rounded up) [user, 2026-12-14]', () => {
  const rows: Array<[number, string]> = [
    [0, '0s'], [0.2, '1s'], [1, '1s'], [1.01, '2s'], [4.2, '5s'], [59.5, '1m'], [60, '1m'], [61, '2m'], [720, '12m'],
    [3599, '1h 0m'], [3600, '1h 0m'], [10000, '2h 47m'], [86400, '1d'], [86401, '2d'], [Infinity, 'never'],
  ]
  it.each(rows)('%d -> %s', (n, s) => expect(durationUp(n)).toBe(s))
})

describe('workTime (tab readings: work avg, work p95, queue wait p95)', () => {
  const rows: Array<[number, string]> = [
    [0.0123, '12ms'], [0.95, '950ms'], [1, '1s'], [2.95, '2.9s'], [3.0, '3s'], [9.99, '9.9s'], [10, '10s'], [125, '2m'],
  ]
  it.each(rows)('%d -> %s', (n, s) => expect(workTime(n)).toBe(s))
})
