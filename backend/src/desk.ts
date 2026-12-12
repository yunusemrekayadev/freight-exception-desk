import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool, type PoolClient } from 'pg';
import { deadline, DeskError, priority, type EventInput, type UpdateInput } from './domain.js';

export interface ExceptionRow extends EventInput {
  id: string;
  reference: string;
  priority: 'high' | 'normal';
  state: 'open' | 'assigned' | 'resolved';
  assignee: string | null;
  receivedAt: Date;
  deadline: Date;
  escalatedAt: Date | null;
  resolvedAt: Date | null;
  revision: number;
}

export interface Activity {
  id: string;
  kind: string;
  actor: string;
  note: string;
  assignee: string | null;
  recordedAt: Date;
}

export interface Filter { search: string; status: string; category: string }
export interface Intake { id: string; replayed: boolean; deadline: Date }
export interface Timer { id: string; deadline: Date }

const selection = `
    SELECT x.id, 'FX-' || lpad(x.reference::text, greatest(4, length(x.reference::text)), '0') AS reference,
        e.carrier, e.external_id AS "externalId", e.tracking, e.type, e.origin, e.destination,
        e.received_at AS "receivedAt", x.priority, x.state, x.assignee, x.deadline,
        x.escalated_at AS "escalatedAt", x.resolved_at AS "resolvedAt", x.revision
    FROM exceptions x JOIN carrier_events e USING(id)
`;

export class Desk {
  constructor(readonly pool: Pool) {}

  async migrate() {
    const ddl = await readFile(new URL('../schema.sql', import.meta.url), 'utf8');
    await this.transaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(619873102)');
      await tx.query(ddl);
    });
  }

  async ingest(event: EventInput, now = new Date()): Promise<Intake> {
    return this.transaction(async (tx) => {
      const id = randomUUID();
      const inserted = await tx.query<{ id: string }>(`
        INSERT INTO carrier_events (id, carrier, external_id, tracking, type, origin, destination, received_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (carrier,external_id) DO NOTHING RETURNING id
      `, [id, event.carrier, event.externalId, event.tracking, event.type, event.origin, event.destination, now]);
      if (!inserted.rowCount) {
        const { rows: [existing] } = await tx.query<ExceptionRow>(
          selection + ' WHERE e.carrier=$1 AND e.external_id=$2', [event.carrier, event.externalId]);
        if (!existing || existing.type !== event.type || existing.tracking !== event.tracking ||
          existing.origin !== event.origin || existing.destination !== event.destination) {
          throw new DeskError(409, 'duplicate_conflict');
        }
        return { id: existing.id, replayed: true, deadline: existing.deadline };
      }
      const due = deadline(event.type, now);
      await tx.query('INSERT INTO exceptions(id, priority, deadline) VALUES($1,$2,$3)', [id, priority(event.type), due]);
      await this.record(tx, id, event.carrier, 'received', '', now);
      return { id, replayed: false, deadline: due };
    });
  }

  async dashboard(filter: Filter) {
    const rows = await this.pool.query<ExceptionRow>(selection + `
        WHERE ($1='' OR strpos(lower(concat_ws(' ',e.tracking,e.external_id,e.carrier,'FX-'||lpad(x.reference::text,greatest(4,length(x.reference::text)),'0'))), lower($1))>0)
          AND ($2='' OR $2=CASE WHEN x.escalated_at IS NOT NULL AND x.state<>'resolved'
            THEN 'escalated' ELSE x.state END)
          AND ($3='' OR e.type=$3)
        ORDER BY (x.state='resolved'), (x.escalated_at IS NULL), (x.priority='normal'), x.deadline, x.reference
        LIMIT 100
      `, [filter.search, filter.status, filter.category]);
    const metrics = await this.pool.query<{ open: number; assigned: number; escalated: number; resolved: number }>(`
      SELECT count(*) FILTER (WHERE state='open' AND escalated_at IS NULL)::int AS open,
        count(*) FILTER (WHERE state='assigned' AND escalated_at IS NULL)::int AS assigned,
        count(*) FILTER (WHERE state<>'resolved' AND escalated_at IS NOT NULL)::int AS escalated,
        count(*) FILTER (WHERE state='resolved')::int AS resolved
      FROM exceptions
    `);
    const upcoming = await this.pool.query<ExceptionRow>(selection + `
      WHERE x.state<>'resolved' AND x.escalated_at IS NULL ORDER BY x.deadline,x.reference LIMIT 4`);
    return { exceptions: rows.rows, metrics: metrics.rows[0], upcoming: upcoming.rows };
  }

  async detail(id: string) {
    const { rows: [exception] } = await this.pool.query<ExceptionRow>(selection + ' WHERE x.id=$1', [id]);
    if (!exception) throw new DeskError(404, 'missing');
    const history = await this.pool.query<Activity>(`
      SELECT id, actor, kind, note, assignee, recorded_at AS "recordedAt" FROM activities
      WHERE exception_id=$1 ORDER BY id DESC
    `, [id]);
    return { exception, history: history.rows };
  }

  async update(id: string, actor: string, input: UpdateInput, now = new Date()) {
    await this.transaction(async (tx) => {
      const { rows: [row] } = await tx.query<{ state: string; revision: number }>(
        'SELECT state, revision FROM exceptions WHERE id=$1 FOR UPDATE', [id]);
      if (!row) throw new DeskError(404, 'missing');
      if (row.revision !== input.revision || row.state === 'resolved') throw new DeskError(409, 'stale');
      if (input.action === 'resolve' && row.state !== 'assigned') throw new DeskError(409, 'needs_assignment');
      if (input.action === 'assign') {
        await tx.query("UPDATE exceptions SET state='assigned',assignee=$2,revision=revision+1 WHERE id=$1", [id, input.assignee]);
        await this.record(tx, id, actor, 'assigned', input.note, now, input.assignee);
      } else {
        await tx.query("UPDATE exceptions SET state='resolved',resolved_at=$2,revision=revision+1 WHERE id=$1", [id, now]);
        await this.record(tx, id, actor, 'resolved', input.note, now);
      }
    });
  }

  async timers(now: Date, future: boolean) {
    const relation = future ? '>' : '<=';
    const { rows } = await this.pool.query<Timer>(`
      SELECT id,deadline FROM exceptions WHERE state<>'resolved' AND escalated_at IS NULL AND deadline ${relation} $1
      ORDER BY deadline,id LIMIT 150
    `, [now]);
    return rows;
  }

  async escalate(id: string, now: Date): Promise<boolean> {
    return this.transaction(async (tx) => {
      const result = await tx.query(`
        UPDATE exceptions SET escalated_at=$2
        WHERE id=$1 AND state<>'resolved' AND escalated_at IS NULL AND deadline<=$2
      `, [id, now]);
      if (!result.rowCount) return false;
      await this.record(tx, id, 'system', 'escalated', '', now);
      return true;
    });
  }

  async seed(now = new Date()) {
    const rows: Array<[EventInput['type'], EventInput['carrier'], string, string, number]> = [
      ['damaged', 'atlas', 'istanbul', 'rotterdam', -50],
      ['misrouted', 'northstar', 'hamburg', 'izmir', -4],
      ['delayed', 'harbor', 'izmir', 'athens', -18],
      ['delayed', 'atlas', 'rotterdam', 'hamburg', -55],
      ['damaged', 'harbor', 'athens', 'istanbul', -12],
      ['misrouted', 'northstar', 'istanbul', 'hamburg', -160],
    ];
    for (const [index, [type, carrier, origin, destination, minutes]] of rows.entries()) {
      const result = await this.ingest({
        type, carrier, origin, destination, externalId: 'DEMO-' + (index + 1), tracking: 'FRT-' + (48215 + index),
      }, new Date(now.getTime() + minutes * 60_000));
      if (result.replayed || ![1, 3, 5].includes(index)) continue;
      await this.update(result.id, 'dispatcher', { revision: 1, action: 'assign', assignee: ['deniz', 'mira', 'alex'][index % 3]!, note: '' }, now);
      if (index === 5) await this.update(result.id, 'lead', { revision: 2, action: 'resolve', assignee: '', note: 'The carrier corrected the route.' }, now);
    }
  }

  private async record(tx: PoolClient, id: string, actor: string, kind: string, note: string, now: Date, assignee?: string) {
    await tx.query('INSERT INTO activities(exception_id,actor,kind,note,recorded_at,assignee) VALUES($1,$2,$3,$4,$5,$6)',
      [id, actor, kind, note, now, assignee ?? null]);
  }

  private async transaction<T>(apply: (tx: PoolClient) => Promise<T>): Promise<T> {
    const tx = await this.pool.connect();
    try {
      await tx.query('BEGIN');
      const result = await apply(tx);
      await tx.query('COMMIT');
      return result;
    } catch (error) {
      await tx.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally { tx.release(); }
  }
}
