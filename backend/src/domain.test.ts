import { describe, expect, it } from 'vitest';
import { deadline, DeskError, eventInput, exceptionId, makeFilter, priority, simulate, updateInput } from './domain.js';

describe('carrier intake', () => {
  const event = { carrier: 'atlas', externalId: 'ATLAS-01', tracking: 'FRT-42', origin: 'istanbul',
    destination: 'athens', type: 'damaged' };

  it('accepts a valid event and rejects unsafe or incomplete input', () => {
    expect(eventInput(event)).toEqual(event);
    for (const input of [null, [], {}, { ...event, destination: 'istanbul' }, { ...event, externalId: 'wrong/id' },
      { ...event, tracking: 'X'.repeat(41) }, { ...event, type: 'missing' }]) {
      expect(() => eventInput(input)).toThrow(DeskError);
    }
  });

  it('applies a shorter deadline to high-priority incidents', () => {
    const received = new Date('2026-01-01T00:00:00Z');
    expect(priority('delayed')).toBe('normal');
    expect(priority('misrouted')).toBe('high');
    expect(deadline('damaged', received).toISOString()).toBe('2026-01-01T00:30:00.000Z');
    expect(deadline('delayed', received).toISOString()).toBe('2026-01-01T02:00:00.000Z');
  });

  it('simulates valid distinct event IDs for all scenarios', () => {
    const simulations = ['delayed', 'damaged', 'misrouted'].map(simulate);
    expect(simulations.map(eventInput)).toEqual(simulations);
    expect(new Set(simulations.map(({ externalId }) => externalId)).size).toBe(3);
    expect(() => simulate('broken')).toThrow(DeskError);
  });
});

describe('case updates and filters', () => {
  it('normalizes UUIDs and rejects invalid IDs', () => {
    expect(exceptionId('DEADBEEF-0000-0000-0000-000000000000')).toBe('deadbeef-0000-0000-0000-000000000000');
    expect(() => exceptionId('14')).toThrow('missing');
  });

  it('validates operator, revision and resolution note', () => {
    expect(updateInput({ revision: 1, action: 'assign', assignee: 'deniz' }).note).toBe('');
    expect(updateInput({ revision: 2, action: 'resolve', note: '  Carrier confirmed.  ' }).note).toBe('Carrier confirmed.');
    for (const input of [{ revision: '2', action: 'assign' }, { revision: -1, action: 'resolve' },
      { revision: 1, action: 'assign', assignee: 'invalid' }, { revision: 2, action: 'resolve', note: 'No' },
      { revision: 2, action: 'resolve', note: 'x'.repeat(801) }]) {
      expect(() => updateInput(input)).toThrow('invalid');
    }
  });

  it('bounds search and ignores unsupported filters', () => {
    expect(makeFilter({ q: ' FRT-4 ', state: 'escalated', type: 'damaged' }))
      .toEqual({ search: 'FRT-4', status: 'escalated', category: 'damaged' });
    expect(makeFilter({ q: 'q'.repeat(500), state: ['assigned'], type: 'bad' }))
      .toEqual({ search: 'q'.repeat(80), status: '', category: '' });
  });
});
