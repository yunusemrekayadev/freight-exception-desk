import { randomUUID } from 'node:crypto';

export const types = ['delayed', 'damaged', 'misrouted'] as const;
export const carriers = ['atlas', 'northstar', 'harbor'] as const;
export const stations = ['istanbul', 'rotterdam', 'hamburg', 'izmir', 'athens'] as const;
export const operators = ['deniz', 'mira', 'alex'] as const;
export type ExceptionType = typeof types[number];
export type Carrier = typeof carriers[number];

export class DeskError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

export interface EventInput {
  carrier: Carrier;
  externalId: string;
  tracking: string;
  type: ExceptionType;
  origin: string;
  destination: string;
}

export interface UpdateInput {
  revision: number;
  action: 'assign' | 'resolve';
  assignee: string;
  note: string;
}

const keyPattern = /^[A-Z0-9][A-Z0-9-]{3,79}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function object(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new DeskError(422, 'invalid');
  return input as Record<string, unknown>;
}

export function exceptionId(id: string) {
  if (!uuidPattern.test(id)) throw new DeskError(404, 'missing');
  return id.toLowerCase();
}

export function eventInput(input: unknown): EventInput {
  const body = object(input);
  const { externalId, tracking } = body;
  const carrier = choice(body.carrier, carriers);
  const type = choice(body.type, types);
  const origin = choice(body.origin, stations);
  const destination = choice(body.destination, stations);
  if (typeof externalId !== 'string' || typeof tracking !== 'string' ||
      !keyPattern.test(externalId) || !keyPattern.test(tracking) || tracking.length > 40 || origin === destination) {
    throw new DeskError(422, 'invalid');
  }
  return { carrier, externalId, tracking, type, origin, destination };
}

export function updateInput(input: unknown): UpdateInput {
  const body = object(input);
  if (typeof body.revision !== 'number' || !Number.isSafeInteger(body.revision) || body.revision < 1 ||
    (body.action !== 'assign' && body.action !== 'resolve')) throw new DeskError(422, 'invalid');
  const note = typeof body.note === 'string' ? body.note.trim() : '';
  if (note.length > 800 || note.includes('\0') || (body.action === 'resolve' && note.length < 8)) {
    throw new DeskError(422, 'invalid');
  }
  return {
    revision: body.revision,
    action: body.action,
    assignee: body.action === 'assign' ? choice(body.assignee, operators) : '',
    note,
  };
}

function choice<const T extends readonly string[]>(value: unknown, choices: T): T[number] {
  if (typeof value !== 'string' || !choices.includes(value)) throw new DeskError(422, 'invalid');
  return value;
}

export function priority(type: ExceptionType): 'high' | 'normal' {
  return type === 'delayed' ? 'normal' : 'high';
}

export function deadline(type: ExceptionType, receivedAt: Date): Date {
  return new Date(receivedAt.getTime() + (priority(type) === 'high' ? 30 : 120) * 60_000);
}

export function simulate(scenario: unknown): EventInput {
  const type = choice(scenario, types);
  const id = randomUUID().toUpperCase();
  const route = {
    delayed: { carrier: 'atlas', origin: 'istanbul', destination: 'hamburg' },
    damaged: { carrier: 'harbor', origin: 'izmir', destination: 'athens' },
    misrouted: { carrier: 'northstar', origin: 'rotterdam', destination: 'hamburg' },
  } as const;
  return { ...route[type], type, externalId: 'SIM-' + id, tracking: 'FX-' + id.slice(0, 8) };
}

export function makeFilter(input: Record<string, unknown>) {
  const search = typeof input.q === 'string' ? input.q.trim().slice(0, 80).replaceAll('\0', '') : '';
  const status = typeof input.state === 'string' && ['open', 'assigned', 'resolved', 'escalated'].includes(input.state)
    ? input.state : '';
  const category = typeof input.type === 'string' && types.some((type) => type === input.type) ? input.type : '';
  return { search, status, category };
}
