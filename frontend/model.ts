export const types = ['delayed', 'damaged', 'misrouted'] as const;
export const operators = ['deniz', 'mira', 'alex'] as const;
export const metrics = ['open', 'assigned', 'escalated', 'resolved'] as const;

export interface CarrierEvent {
  carrier: string;
  externalId: string;
  tracking: string;
  type: typeof types[number];
  origin: string;
  destination: string;
}

export interface ExceptionRow extends CarrierEvent {
  id: string;
  reference: string;
  priority: 'high' | 'normal';
  state: 'open' | 'assigned' | 'resolved';
  assignee: string | null;
  receivedAt: string;
  deadline: string;
  escalatedAt: string | null;
  revision: number;
}

export interface Board {
  exceptions: ExceptionRow[];
  metrics: Record<typeof metrics[number], number>;
  upcoming: ExceptionRow[];
}

export interface Detail {
  exception: ExceptionRow;
  history: { id: string; kind: string; actor: string; note: string; assignee: string | null; recordedAt: string }[];
}

export interface Account { name: 'dispatcher' | 'lead'; demo: boolean }
export interface FeedResponse { id: string; event: CarrierEvent; replayed: boolean }

class ApiError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

export async function api<T>(path: string, payload?: unknown): Promise<T> {
  const response = await fetch('/api' + path, payload === undefined ? undefined : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Freight-Desk': '1' },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const parsed: { error?: string } = await response.json().catch(() => ({}));
    throw new ApiError(response.status, parsed.error ?? 'unavailable');
  }
  return response.status === 204 ? undefined as T : response.json() as Promise<T>;
}

export function apiError(error: unknown) {
  return error instanceof ApiError ? error.code : 'unavailable';
}
