import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { createClient } from 'redis';
import { DeskError, object } from './domain.js';
import { Desk, type Timer } from './desk.js';

export type Cache = ReturnType<typeof redisConnection>;
export type Profile = { name: 'dispatcher' | 'lead' };
type Secret = { salt: Buffer; hash: Buffer };

export function redisConnection() {
  const client = createClient({
    password: process.env.FREIGHT_REDIS_PASSWORD,
    socket: { host: process.env.FREIGHT_REDIS_HOST ?? 'localhost', connectTimeout: 3000 },
    disableOfflineQueue: true,
  });
  client.on('error', (error: Error) => console.warn('Redis connection:', error.message));
  return client;
}

export class Sessions {
  private constructor(private readonly cache: Cache, private readonly prefix: string,
    private readonly dispatcher: Secret, private readonly lead: Secret) {}

  static async create(cache: Cache, prefix: string, dispatcherPassword: string, leadPassword: string) {
    if ([dispatcherPassword, leadPassword].some((key) => key.length < 14 || key.length > 128) ||
        dispatcherPassword === leadPassword) throw new Error('Set distinct 14–128 character staff passwords.');
    const [dispatcher, lead] = await Promise.all([makeSecret(dispatcherPassword), makeSecret(leadPassword)]);
    return new Sessions(cache, prefix, dispatcher, lead);
  }

  async signIn(input: unknown, source: string) {
    const key = this.prefix + ':attempt:' + digest(source);
    const attempts = await this.cache.eval(`
      local count = redis.call('INCR', KEYS[1])
      if count == 1 then redis.call('EXPIRE', KEYS[1], 60) end
      return count
    `, { keys: [key] });
    if (Number(attempts) > 12) throw new DeskError(429, 'limited');
    const body = object(input);
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    if (typeof body.password !== 'string' || body.password.length > 128) throw new DeskError(401, 'bad_login');

    const credentials = username === 'lead' ? this.lead : this.dispatcher;
    const hashed = await derive(body.password, credentials.salt);
    if (!timingSafeEqual(hashed, credentials.hash) || (username !== 'lead' && username !== 'dispatcher')) {
      throw new DeskError(401, 'bad_login');
    }
    const token = randomBytes(32).toString('base64url');
    await this.cache.set(this.tokenKey(token), username, { expiration: { type: 'EX', value: 8 * 60 * 60 } });
    return { token, profile: { name: username } satisfies Profile };
  }

  async read(token: string | undefined): Promise<Profile> {
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new DeskError(401, 'sign_in');
    const username = await this.cache.get(this.tokenKey(token));
    if (username !== 'lead' && username !== 'dispatcher') throw new DeskError(401, 'sign_in');
    return { name: username };
  }

  async revoke(token: string | undefined) {
    if (token && /^[A-Za-z0-9_-]{43}$/.test(token)) await this.cache.del(this.tokenKey(token));
  }

  private tokenKey(token: string) { return this.prefix + ':session:' + digest(token); }
}

export class Escalations {
  private running = false;
  private readonly key: string;

  constructor(private readonly desk: Desk, private readonly cache: Cache, prefix: string) {
    this.key = prefix + ':escalation';
  }

  async index(timer: Timer) {
    await this.cache.zAdd(this.key, { score: timer.deadline.getTime(), value: timer.id });
  }

  async remove(id: string) { await this.cache.zRem(this.key, id); }

  async refresh(now = new Date()) {
    if (this.running) return;
    this.running = true;
    try {
      const cached = await this.cache.zRangeByScore(this.key, 0, now.getTime(), { LIMIT: { offset: 0, count: 150 } })
        .catch(() => []);
      const due = await this.desk.timers(now, false);
      for (const id of new Set([...cached, ...due.map((timer) => timer.id)])) {
        await this.desk.escalate(id, now);
        await this.remove(id).catch(() => undefined);
      }
      const future = await this.desk.timers(now, true);
      if (future.length) {
        await this.cache.zAdd(this.key, future.map((timer) => ({ score: timer.deadline.getTime(), value: timer.id })))
          .catch(() => undefined);
      }
    } finally { this.running = false; }
  }
}

function digest(value: string) { return createHash('sha256').update(value).digest('hex'); }

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (error, hash) => error ? reject(error) : resolve(hash));
  });
}

async function makeSecret(password: string) {
  const salt = randomBytes(16);
  return { salt, hash: await derive(password, salt) };
}
