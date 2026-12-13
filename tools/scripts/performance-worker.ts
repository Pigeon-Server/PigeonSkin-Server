import worker, * as classes from '../../apps/server/src/index.ts';
import type { Bindings } from '../../apps/server/src/core/env.ts';
import { AsyncLocalStorage } from 'node:async_hooks';

interface TraceOwner { route: string; phase: string; requestId?: string; scenario?: string }
interface DiagnosticBindings extends Bindings { TRACE: Fetcher; DIAGNOSTIC_AI?: string }
interface DiagnosticD1Result { meta?: { rows_read?: number; rows_written?: number }; success?: boolean }
interface DiagnosticD1Session {
  _sendOrThrow(...args: unknown[]): Promise<DiagnosticD1Result[]>;
}
type DurableObjectConstructor = new (state: DurableObjectState, env: Bindings) => {
  fetch(request: Request): Promise<Response>;
  alarm?(): Promise<void>;
};
type QueueBatch = Parameters<typeof worker.queue>[0];
type QueueBody = QueueBatch['messages'][number]['body'];
type ScheduledEvent = Parameters<typeof worker.scheduled>[0];

const context = new AsyncLocalStorage<TraceOwner>();
const wrapped = new WeakSet<object>();
const cachedNamespaces = new WeakSet<object>();
const log = console.log;
console.log = (...args: unknown[]) => { if (!/^(?:<--|-->)/.test(String(args[0]))) log(...args); };

async function withClock<T>(time: number, operation: () => Promise<T>): Promise<T> {
  const RealDate = globalThis.Date;
  if (time) globalThis.Date = class extends RealDate { constructor(value?: string | number) { super(value ?? time); } static now() { return time; } } as DateConstructor;
  try { return await operation(); }
  finally { globalThis.Date = RealDate; }
}

function traceDatabase(db: D1Database, trace: Fetcher) {
  const session = (db.prepare('SELECT 1') as D1PreparedStatement & { dbSession?: DiagnosticD1Session }).dbSession;
  if (!session || typeof session._sendOrThrow !== 'function') throw new Error('Unsupported local D1 tracing interface');
  if (wrapped.has(session)) return;
  wrapped.add(session);
  const send = session._sendOrThrow;
  session._sendOrThrow = async function (...args: unknown[]) {
    const owner = context.getStore() ?? { route: 'background', phase: 'background' };
    const started = Date.now();
    try {
      const results = await send.apply(this, args);
      const statements = Array.isArray(args[1]) ? args[1] : [args[1]];
      for (let index = 0; index < statements.length; index++) {
        const result = results[index];
        const sql = String(statements[index]).replace(/\s+/g, ' ').trim();
        const event = { ...owner, timestamp: Date.now(), sql, operation: sql.match(/^\w+/)?.[0]?.toUpperCase(), durationMs: Date.now() - started, rowsRead: result?.meta?.rows_read ?? null, rowsWritten: result?.meta?.rows_written ?? null, success: result?.success !== false };
        await trace.fetch('http://trace/sql', { method: 'POST', body: JSON.stringify(event) });
      }
      return results;
    } catch (error) {
      await trace.fetch('http://trace/sql', { method: 'POST', body: JSON.stringify({ ...owner, timestamp: Date.now(), sql: String(args[1]).replace(/\s+/g, ' '), durationMs: Date.now() - started, success: false, error: String(error).slice(0, 160) }) });
      throw error;
    }
  };
}

function prepare(env: DiagnosticBindings) {
  traceDatabase(env.DB, env.TRACE);
  if (env.PUBLIC_CACHE && !cachedNamespaces.has(env.PUBLIC_CACHE)) {
    cachedNamespaces.add(env.PUBLIC_CACHE);
    const get = env.PUBLIC_CACHE.get.bind(env.PUBLIC_CACHE);
    env.PUBLIC_CACHE.get = new Proxy(get, {
      async apply(target, thisArg, args: unknown[]) {
        const value: unknown = await Reflect.apply(target, thisArg, args);
        if (String(args[0]).startsWith('pigeon:v1:')) await env.TRACE.fetch('http://trace/cache', { method: 'POST', body: JSON.stringify({ ...context.getStore(), layer: 'kv', hit: value !== null, timestamp: Date.now() }) });
        return value;
      },
    });
  }
  if (env.DIAGNOSTIC_AI) env.AI = { run: async () => { throw Object.assign(new Error('4006: used up your daily free allocation'), { code: 4006 }); } };
  return env;
}

function metadata(request: Request, fallback = 'http') {
  const url = new URL(request.url);
  return { requestId: request.headers.get('x-diagnostic-id') || crypto.randomUUID(), route: `${request.method} ${url.pathname}`, scenario: request.headers.get('x-diagnostic-scenario') || fallback, phase: request.headers.get('x-diagnostic-phase') || 'browser' };
}

function tracedClass(Base: DurableObjectConstructor, name: string) {
  return class extends Base {
    constructor(state: DurableObjectState, env: DiagnosticBindings) { super(state, prepare(env)); }
    fetch(request: Request) {
      if (new URL(request.url).pathname === '/__diagnostic/alarm') return withClock(Number(new URL(request.url).searchParams.get('time')), async () => { await this.alarm(); return new Response(null, { status: 204 }); });
      return context.run(metadata(request, name), () => super.fetch(request));
    }
    alarm() {
      const alarm = super.alarm;
      if (!alarm) throw new Error(`${name} has no alarm handler`);
      return context.run({ route: `alarm:${name}`, phase: 'background', scenario: name }, () => alarm.call(this));
    }
  };
}

export const DerivativeGenerator = tracedClass(classes.DerivativeGenerator, 'derivatives');
export const OfficialResourceUpdater = tracedClass(classes.OfficialResourceUpdater, 'official');
export const TextureSanitizer = tracedClass(classes.TextureSanitizer, 'sanitize');
export const CachePublisher = tracedClass(classes.CachePublisher, 'cache-publisher');
export const Workloads = tracedClass(classes.Workloads, 'workloads');

export default {
  async fetch(request: Request, env: DiagnosticBindings, ctx: ExecutionContext) {
    prepare(env);
    return context.run(metadata(request), async () => {
      if (new URL(request.url).pathname === '/__diagnostic/queue') {
        let acknowledged = false, retryAfter: number | null = null;
        const body = await request.json<QueueBody>();
        const ack = () => { acknowledged = true; };
        const retry = (options?: QueueRetryOptions) => { retryAfter = options?.delaySeconds ?? 0; };
        const batch: QueueBatch = {
          queue: 'email', metadata: { metrics: { backlogCount: 0, backlogBytes: 0 } },
          messages: [{ id: crypto.randomUUID(), timestamp: new Date(), attempts: 1, body, ack, retry }],
          ackAll: ack, retryAll: retry,
        };
        await worker.queue(batch, env);
        return Response.json({ acknowledged, retryAfter });
      }
      if (new URL(request.url).pathname === '/__diagnostic/scheduled') {
        const pending: Promise<unknown>[] = [];
        const RealDate = globalThis.Date;
        const time = Number(new URL(request.url).searchParams.get('time'));
        if (time) globalThis.Date = class extends RealDate { constructor(value?: string | number) { super(value ?? time); } static now() { return time; } } as DateConstructor;
        try {
          const cron = new URL(request.url).searchParams.get('cron') || '* * * * *';
          const event = Object.assign(new Event('scheduled'), {
            cron, scheduledTime: Date.now(), noRetry() {}, waitUntil(p: Promise<unknown>) { pending.push(p); },
          });
          const scheduledContext = new Proxy(ctx, {
            get(target, key, receiver) {
              if (key === 'waitUntil') return (p: Promise<unknown>) => { pending.push(p); };
              return Reflect.get(target, key, receiver);
            },
          });
          await worker.scheduled(event, env, scheduledContext);
          const results = await Promise.allSettled(pending);
          if (results.some(result => result.status === 'rejected')) return Response.json({ completed: false }, { status: 500 });
          if (new URL(request.url).searchParams.has('alarms')) for (const [binding, id] of [['CACHE_PUBLISHER', 'public-cache'], ['CACHE_PUBLISHER', 'sitemap'], ['TEXTURE_SANITIZER', 'textures'], ['OFFICIAL_RESOURCES', 'official-catalog']] as const) {
            const namespace = env[binding];
            if (!namespace) return Response.json({ completed: false }, { status: 500 });
            const response = await namespace.get(namespace.idFromName(id)).fetch(`https://diagnostic/__diagnostic/alarm?time=${time}`);
            await response.arrayBuffer();
            if (!response.ok) return Response.json({ completed: false }, { status: 500 });
          }
        } finally { globalThis.Date = RealDate; }
        return Response.json({ completed: true });
      }
      return worker.fetch(request, env, ctx);
    });
  },
  scheduled(event: ScheduledEvent, env: DiagnosticBindings, ctx: ExecutionContext) { return context.run({ route: `cron:${event.cron}`, phase: 'background' }, () => worker.scheduled(event, prepare(env), ctx)); },
  queue(batch: QueueBatch, env: DiagnosticBindings) { return context.run({ route: `queue:${batch.queue}`, phase: 'background' }, () => worker.queue(batch, prepare(env))); },
};
