import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { after, before, test } from 'node:test';
import pg from 'pg';
import { Desk } from '../dist/desk.js';
import { simulate } from '../dist/domain.js';
import { Escalations, redisConnection, Sessions } from '../dist/infra.js';
import { createServer } from '../dist/server.js';

const key = randomBytes(6).toString('hex');
const schema = 'freight_test_' + key;
const prefix = 'freight-test-' + key;
const admin = new pg.Pool();
const pool = new pg.Pool({ options: '-c search_path=' + schema + ',public' });
const desk = new Desk(pool);
const cache = redisConnection();
const scheduler = new Escalations(desk, cache, prefix);
const password = 'dispatcher-test-fixture';
const origin = 'http://freight.test';
let app, url, setup = false;

before(async () => {
  await admin.query('CREATE SCHEMA ' + schema);
  setup = true;
  await desk.migrate();
  await cache.connect();
  const sessions = await Sessions.create(cache, prefix, password, 'shift-lead-test-fixture');
  app = await createServer({ origin, secure: true, demo: true }, desk, cache, sessions, scheduler);
  await app.listen(0, '127.0.0.1');
  url = await app.getUrl();
});

after(async () => {
  await app?.close();
  if (cache.isOpen) {
    const keys = await cache.keys(prefix + ':*');
    if (keys.length) await cache.del(keys);
    cache.destroy();
  }
  await pool.end();
  if (setup) await admin.query('DROP SCHEMA ' + schema + ' CASCADE');
  await admin.end();
});

function post(path, body, headers = {}, cookie = '') {
  return fetch(url + '/api' + path, { method: 'POST', body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', 'X-Freight-Desk': '1', Cookie: cookie, ...headers } });
}

test('concurrent duplicate delivery creates one carrier event, case and activity', async () => {
  const event = simulate('misrouted');
  const [a, b] = await Promise.all([desk.ingest(event), desk.ingest(event)]);
  assert.equal(a.id, b.id);
  assert.notEqual(a.replayed, b.replayed);
  assert.deepEqual((await desk.detail(a.id)).history.map(({ kind }) => kind), ['received']);
  await assert.rejects(desk.ingest({ ...event, tracking: 'OTHER-01' }), { code: 'duplicate_conflict' });
  const board = await desk.dashboard({ search: event.tracking.toLowerCase(), status: 'open', category: 'misrouted' });
  assert.deepEqual(board.exceptions.map(({ id }) => id), [a.id]);
  assert.equal((await desk.dashboard({ search: event.tracking, status: 'assigned', category: '' })).exceptions.length, 0);
});

test('deadline index is rebuilt and missing Redis data cannot skip a due case', async () => {
  const now = new Date();
  const late = await desk.ingest(simulate('damaged'), new Date(now.getTime() - 45 * 60_000));
  const upcoming = await desk.ingest(simulate('delayed'), now);
  const resolved = await desk.ingest(simulate('damaged'), new Date(now.getTime() - 45 * 60_000));
  await desk.update(resolved.id, 'lead', { revision: 1, action: 'assign', assignee: 'mira', note: '' });
  await desk.update(resolved.id, 'lead', { revision: 2, action: 'resolve', assignee: '', note: 'Repacked safely.' });
  await scheduler.index(late);
  await scheduler.index(resolved);
  assert.equal(await cache.zScore(prefix + ':escalation', late.id), late.deadline.getTime());
  await scheduler.remove(late.id);
  assert.equal(await cache.zScore(prefix + ':escalation', late.id), null);

  const secondWorker = new Escalations(desk, cache, prefix);
  await Promise.all([scheduler.refresh(now), secondWorker.refresh(now)]);
  await scheduler.refresh(now);
  const detail = await desk.detail(late.id);
  assert.ok(detail.exception.escalatedAt);
  assert.deepEqual(detail.history.map(({ kind }) => kind), ['escalated', 'received']);
  assert.equal((await desk.detail(upcoming.id)).exception.escalatedAt, null);
  assert.equal((await desk.detail(resolved.id)).exception.escalatedAt, null);
  assert.equal(await cache.zScore(prefix + ':escalation', upcoming.id), upcoming.deadline.getTime());
  assert.equal(await cache.zScore(prefix + ':escalation', resolved.id), null);
  const board = await desk.dashboard({ search: detail.exception.tracking, status: 'escalated', category: '' });
  assert.deepEqual(board.exceptions.map(({ id }) => id), [late.id]);
  assert.equal(board.metrics.escalated, 1);
  assert.equal(board.metrics.open, 2);
});

test('API guards the workspace and persists the assignment and resolution workflow', async () => {
  assert.equal((await fetch(url + '/api/health')).status, 200);
  assert.equal((await fetch(url + '/api/desk')).status, 401);
  assert.equal((await post('/session', {}, { 'X-Freight-Desk': '' })).status, 403);
  assert.equal((await post('/session', { username: 'lead', password: 'wrong' })).status, 401);
  const signedIn = await post('/session', { username: 'dispatcher', password }, { Origin: origin });
  assert.equal(signedIn.status, 200);
  assert.deepEqual(await signedIn.json(), { name: 'dispatcher', demo: true });
  const setCookie = signedIn.headers.get('set-cookie');
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Secure/i);
  assert.match(setCookie, /SameSite=Strict/i);
  const cookie = setCookie.split(';')[0];
  const headers = { Cookie: cookie };

  assert.equal((await post('/feed', { scenario: 'missing' }, {}, cookie)).status, 422);
  assert.equal((await post('/feed', { scenario: 'delayed' }, { Origin: 'http://other.test' }, cookie)).status, 403);
  const created = await post('/feed', { scenario: 'delayed' }, {}, cookie);
  assert.equal(created.status, 201);
  const intake = await created.json();
  assert.equal(intake.replayed, false);
  const replay = await (await post('/feed', { event: intake.event }, {}, cookie)).json();
  assert.equal(replay.id, intake.id);
  assert.equal(replay.replayed, true);

  const path = '/exceptions/' + intake.id;
  const read = async () => (await fetch(url + '/api' + path, { headers })).json();
  assert.equal((await read()).exception.state, 'open');
  assert.equal((await post(path, { revision: 1, action: 'resolve', note: 'Confirmed arrival.' }, {}, cookie)).status, 409);
  const assignments = await Promise.all(['deniz', 'alex'].map((assignee) =>
    post(path, { revision: 1, action: 'assign', assignee, note: 'Carrier called.' }, {}, cookie)));
  assert.deepEqual(assignments.map(({ status }) => status).sort(), [204, 409]);
  assert.equal((await post(path, { revision: 2, action: 'resolve', note: 'Confirmed arrival.' }, {}, cookie)).status, 204);
  const { exception, history } = await read();
  assert.equal(exception.state, 'resolved');
  assert.equal(exception.revision, 3);
  assert.deepEqual(history.map(({ kind }) => kind), ['resolved', 'assigned', 'received']);
  assert.equal(history[0].actor, 'dispatcher');
  assert.equal(history[0].note, 'Confirmed arrival.');
  assert.equal(history[1].assignee, exception.assignee);

  assert.equal((await post('/session/end', {}, {}, cookie)).status, 204);
  assert.equal((await fetch(url + '/api/session', { headers })).status, 401);
});

test('initial demo data can be loaded twice without overwriting case history', async () => {
  await desk.seed();
  const filter = { search: 'FRT-48220', status: '', category: '' };
  const caseId = (await desk.dashboard(filter)).exceptions[0].id;
  await desk.seed();
  const detail = await desk.detail(caseId);
  assert.equal(detail.exception.state, 'resolved');
  assert.equal(detail.history.length, 3);
});
