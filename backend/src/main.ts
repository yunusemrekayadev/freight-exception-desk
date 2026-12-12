import { Pool } from 'pg';
import { Desk } from './desk.js';
import { Escalations, redisConnection, Sessions } from './infra.js';
import { createServer } from './server.js';

function required(key: string) {
  const value = process.env[key];
  if (!value) throw new Error('Set ' + key + ' before starting Freight Exception Desk.');
  return value;
}

const pool = new Pool({ max: 12, connectionTimeoutMillis: 4000, statement_timeout: 7000 });
pool.on('error', (error) => console.warn('PostgreSQL connection:', error.message));
const cache = redisConnection();
try {
  await cache.connect();
  const options = {
    origin: required('FREIGHT_ORIGIN'),
    secure: process.env.FREIGHT_SECURE_COOKIES !== 'false',
    demo: process.env.FREIGHT_DEMO === 'true',
    site: process.env.FREIGHT_SITE ?? 'site',
  };
  const desk = new Desk(pool);
  await desk.migrate();
  if (options.demo) await desk.seed();
  const sessions = await Sessions.create(cache, 'freight', required('FREIGHT_DISPATCHER_PASSWORD'), required('FREIGHT_LEAD_PASSWORD'));
  const scheduler = new Escalations(desk, cache, 'freight');
  await scheduler.refresh();
  const app = await createServer(options, desk, cache, sessions, scheduler);
  const worker = setInterval(() => { void scheduler.refresh().catch((error) => console.warn('Escalation worker:', error)); }, 5000);
  await app.listen(8080, '0.0.0.0');
  console.log('Freight Exception Desk listening on :8080');
  async function stop() {
    clearInterval(worker);
    await app.close();
    if (cache.isOpen) cache.destroy();
    await pool.end();
  }
  process.once('SIGTERM', () => { void stop(); });
  process.once('SIGINT', () => { void stop(); });
} catch (error) {
  if (cache.isOpen) cache.destroy();
  await pool.end();
  throw error;
}
