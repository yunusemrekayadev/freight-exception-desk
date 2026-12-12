import 'reflect-metadata';
import {
  ArgumentsHost, Body, Catch, Controller, Get, HttpCode, HttpException, Inject,
  Module, Param, Post, Query, Req, Res, type ExceptionFilter,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { resolve } from 'node:path';
import { Desk } from './desk.js';
import { DeskError, eventInput, exceptionId, makeFilter, object, simulate, updateInput } from './domain.js';
import { Escalations, Sessions, type Cache } from './infra.js';

export interface ServerOptions { origin: string; secure: boolean; demo: boolean; site?: string }
const configToken = Symbol('config');
const cacheToken = Symbol('cache');
const cookieName = 'freight_session';

@Catch()
class ErrorResponse implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    if (error instanceof DeskError) response.status(error.status).json({ error: error.code });
    else if (error instanceof HttpException) response.status(error.getStatus()).json({ error: 'invalid' });
    else {
      console.error('Request failed:', error instanceof Error ? error.message : error);
      response.status(500).json({ error: 'unavailable' });
    }
  }
}

@Controller('/api')
class WorkspaceApi {
  constructor(
    @Inject(Desk) private readonly desk: Desk,
    @Inject(Sessions) private readonly sessions: Sessions,
    @Inject(Escalations) private readonly scheduler: Escalations,
    @Inject(configToken) private readonly options: ServerOptions,
    @Inject(cacheToken) private readonly cache: Cache,
  ) {}

  @Get('/health')
  async health() {
    try {
      await Promise.all([this.desk.pool.query('SELECT id FROM exceptions LIMIT 1'), this.cache.ping()]);
      return { status: 'ok' };
    } catch { throw new DeskError(503, 'unavailable'); }
  }

  @Get('/session')
  async session(@Req() request: Request) {
    return { ...await this.sessions.read(token(request)), demo: this.options.demo };
  }

  @Post('/session')
  @HttpCode(200)
  async signIn(@Req() request: Request, @Res({ passthrough: true }) response: Response, @Body() body: unknown) {
    const result = await this.sessions.signIn(body, request.ip ?? 'unknown');
    await this.sessions.revoke(token(request));
    response.cookie(cookieName, result.token, { ...cookieOptions(this.options.secure), maxAge: 8 * 60 * 60_000 });
    return { ...result.profile, demo: this.options.demo };
  }

  @Post('/session/end')
  @HttpCode(204)
  async signOut(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    await this.sessions.revoke(token(request));
    response.clearCookie(cookieName, cookieOptions(this.options.secure));
  }

  @Get('/desk')
  async list(@Req() request: Request, @Query() query: Record<string, unknown>) {
    await this.sessions.read(token(request));
    return this.desk.dashboard(makeFilter(query));
  }

  @Get('/exceptions/:id')
  async detail(@Req() request: Request, @Param('id') id: string) {
    await this.sessions.read(token(request));
    return this.desk.detail(exceptionId(id));
  }

  @Post('/exceptions/:id')
  @HttpCode(204)
  async update(@Req() request: Request, @Param('id') value: string, @Body() input: unknown) {
    const actor = await this.sessions.read(token(request));
    const id = exceptionId(value);
    const update = updateInput(input);
    await this.desk.update(id, actor.name, update);
    if (update.action === 'resolve') await this.scheduler.remove(id).catch(() => undefined);
  }

  @Post('/feed')
  async feed(@Req() request: Request, @Body() input: unknown) {
    await this.sessions.read(token(request));
    if (!this.options.demo) throw new DeskError(404, 'missing');
    const body = object(input);
    const event = body.event === undefined ? simulate(body.scenario) : eventInput(body.event);
    const result = await this.desk.ingest(event);
    if (!result.replayed) await this.scheduler.index(result).catch(() => undefined);
    return { id: result.id, replayed: result.replayed, event };
  }
}

export async function createServer(options: ServerOptions, desk: Desk, cache: Cache, sessions: Sessions, scheduler: Escalations) {
  @Module({
    controllers: [WorkspaceApi],
    providers: [
      { provide: Desk, useValue: desk }, { provide: Sessions, useValue: sessions },
      { provide: Escalations, useValue: scheduler }, { provide: configToken, useValue: options },
      { provide: cacheToken, useValue: cache },
    ],
  })
  class WorkspaceModule {}

  const app = await NestFactory.create(WorkspaceModule, { logger: ['error', 'warn'], bodyParser: false });
  app.useGlobalFilters(new ErrorResponse());
  app.use(helmet({
    contentSecurityPolicy: {
      directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'"], imgSrc: ["'self'"],
        connectSrc: ["'self'"], objectSrc: ["'none'"], upgradeInsecureRequests: null },
    },
    strictTransportSecurity: options.secure,
    referrerPolicy: { policy: 'same-origin' },
  }));
  app.use('/api', (req: Request, res: Response, next: NextFunction) => {
    res.set('Cache-Control', 'no-store');
    if (req.method === 'POST') {
      const origin = req.get('Origin');
      if (req.get('X-Freight-Desk') !== '1' || req.get('Sec-Fetch-Site') === 'cross-site' ||
          (origin !== undefined && origin !== options.origin)) {
        res.status(403).json({ error: 'forbidden' });
        return;
      }
    }
    next();
  });
  app.use(express.json({ limit: '16kb' }));
  if (options.site) {
    const root = resolve(options.site);
    app.use(express.static(root, { index: false }));
    const http = app.getHttpAdapter().getInstance() as express.Express;
    http.get(/^\/(?:en|tr)(?:\/exceptions\/[0-9a-f-]{36})?\/?$|^\/$/i,
      (_req, response) => { response.sendFile('index.html', { root }); });
  }
  return app;
}

function cookieOptions(secure: boolean) {
  return { httpOnly: true, sameSite: 'strict' as const, secure, path: '/' };
}

function token(request: Request) {
  return request.headers.cookie?.split(';').map((pair) => pair.trim())
    .find((pair) => pair.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
}
