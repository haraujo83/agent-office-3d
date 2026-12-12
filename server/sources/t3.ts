/**
 * T3 Code source: reads the T3 Code state database (statev2.sqlite, read-only)
 * and turns its unsettled threads into T3 adapter envelopes
 * (server/adapters/t3/normalize.ts).
 *
 * Read: thread title, project title, provider instance (display name from
 * settings.json), model, status of the latest run, unresolved runtime requests,
 * running native subagents (title only) and the native session id of Claude
 * threads, used to merge them with the Claude Code hook events. Messages,
 * prompts and tool data are never read.
 *
 * The schema is internal to T3 Code: if a query fails the poll is skipped and
 * logged once, the service keeps running.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Logger } from '../core/log.ts';

export interface T3SourceOptions {
  /** statev2.sqlite path. */
  dbPath: string;
  /** settings.json path (provider display names). Optional. */
  settingsPath?: string;
  /** Poll interval in ms. Default 5000. */
  intervalMs?: number;
}

export type T3RunStatus = 'running' | 'completed' | 'failed' | 'interrupted' | 'cancelled';

export interface T3Thread {
  id: string;
  title: string;
  project?: string;
  provider?: string;
  model?: string;
  /** Claude Code session_id of the thread (hooks), when the provider is Claude. */
  nativeSessionId?: string;
  run?: T3RunStatus;
  pendingRequests: number;
  subagents: { id: string; title?: string }[];
}

export type T3Payload = Record<string, unknown> & { event: string; thread: string };
export interface T3Envelope {
  v: 1;
  source: 'hook';
  ts: number;
  payload: T3Payload;
}

const HEARTBEAT_MS = 60_000;
/** Below the engine's 3 h inactivity removal: idle threads are re-announced before they can be removed. */
const KEEPALIVE_MS = 2 * 60 * 60_000;

type Phase = 'idle' | 'working' | 'waiting';

interface Tracked {
  title: string;
  provider?: string;
  project?: string;
  model?: string;
  phase: Phase;
  lastEmit: number;
  lastBeat: number;
  subs: Set<string>;
}

function phaseOf(t: T3Thread): Phase {
  if (t.pendingRequests > 0) return 'waiting';
  return t.run === 'running' ? 'working' : 'idle';
}

/**
 * Pure state machine: feed it the unsettled threads of each poll, get envelopes back.
 * `hookActive(threadId)` tells whether Claude Code hooks currently drive that thread:
 * then only open / meta / close are sent, the hooks bring state and subagents.
 */
export class T3Tracker {
  private threads = new Map<string, Tracked>();
  private lastTs = 0;

  private env(ts: number, payload: T3Payload): T3Envelope {
    this.lastTs = Math.max(this.lastTs, ts);
    return { v: 1, source: 'hook', ts: this.lastTs, payload };
  }

  private base(id: string, t: Tracked): T3Payload {
    return { event: '', thread: id, title: t.title, provider: t.provider, project: t.project, model: t.model };
  }

  update(threads: T3Thread[], now: number, hookActive: (threadId: string) => boolean = () => false): T3Envelope[] {
    const out: T3Envelope[] = [];
    const seen = new Set<string>();
    const emit = (id: string, t: Tracked, extra: Record<string, unknown>) => {
      t.lastEmit = now;
      out.push(this.env(now, { ...this.base(id, t), ...extra } as T3Payload));
    };

    for (const th of threads) {
      if (!th || typeof th.id !== 'string') continue;
      seen.add(th.id);
      const hooks = hookActive(th.id);
      const phase = phaseOf(th);
      let t = this.threads.get(th.id);
      if (!t) {
        t = { title: th.title, provider: th.provider, project: th.project, model: th.model, phase: 'idle', lastEmit: now, lastBeat: now, subs: new Set() };
        this.threads.set(th.id, t);
        emit(th.id, t, { event: 'thread.open' });
      } else if (t.title !== th.title || t.provider !== th.provider || t.project !== th.project || t.model !== th.model) {
        Object.assign(t, { title: th.title, provider: th.provider, project: th.project, model: th.model });
        emit(th.id, t, { event: 'thread.meta' });
      }

      if (hooks) {
        t.phase = phase;
        t.subs = new Set(th.subagents.map((s) => s.id));
      } else {
        if (phase !== t.phase) {
          if (t.phase === 'waiting' && phase !== 'waiting') emit(th.id, t, { event: 'request.close' });
          if (phase === 'working' && t.phase === 'idle') emit(th.id, t, { event: 'run.start' });
          if (phase === 'waiting') emit(th.id, t, { event: 'request.open' });
          if (phase === 'idle') emit(th.id, t, { event: 'run.end', result: th.run ?? 'completed' });
          t.phase = phase;
          t.lastBeat = now;
        } else if (phase === 'working' && now - t.lastBeat >= HEARTBEAT_MS) {
          emit(th.id, t, { event: 'heartbeat' });
          t.lastBeat = now;
        }
        const current = new Set<string>();
        for (const s of th.subagents) {
          current.add(s.id);
          if (!t.subs.has(s.id)) emit(th.id, t, { event: 'sub.start', sub: s.id, subTitle: s.title });
        }
        for (const id of t.subs) if (!current.has(id)) emit(th.id, t, { event: 'sub.stop', sub: id });
        t.subs = current;
      }

      if (now - t.lastEmit >= KEEPALIVE_MS) emit(th.id, t, { event: 'thread.meta' });
    }

    for (const [id, t] of [...this.threads]) {
      if (seen.has(id)) continue;
      this.threads.delete(id);
      emit(id, t, { event: 'thread.close' });
    }
    return out;
  }
}

/* ------------------------------ database read ------------------------------ */

interface SqliteDb {
  prepare(sql: string): { all(...params: unknown[]): unknown[] };
  close(): void;
}

const THREADS_SQL = `
SELECT t.thread_id AS id, t.title AS title, t.provider_instance_id AS instance, p.title AS project,
       json_extract(t.payload_json, '$.modelSelection.model') AS model,
       json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') AS native,
       pt.driver AS driver,
       (SELECT r.status FROM orchestration_v2_projection_runs r
         WHERE r.thread_id = t.thread_id ORDER BY r.ordinal DESC LIMIT 1) AS run,
       (SELECT count(*) FROM orchestration_v2_projection_runtime_requests q
         WHERE q.thread_id = t.thread_id AND q.resolved_at IS NULL
           AND q.status NOT IN ('resolved', 'cancelled', 'expired', 'failed')) AS pending
  FROM orchestration_v2_projection_threads t
  LEFT JOIN projection_projects p ON p.project_id = t.project_id
  LEFT JOIN orchestration_v2_projection_provider_threads pt ON pt.provider_thread_id = t.active_provider_thread_id
 WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
   AND json_extract(t.payload_json, '$.settledAt') IS NULL`;

const SUBAGENTS_SQL = `
SELECT s.thread_id AS thread, s.subagent_id AS id, s.child_thread_id AS child,
       json_extract(s.payload_json, '$.title') AS title
  FROM orchestration_v2_projection_subagents s
 WHERE s.completed_at IS NULL AND s.status NOT IN ('completed', 'failed', 'cancelled', 'interrupted')`;

const RUN_STATUSES = new Set<T3RunStatus>(['running', 'completed', 'failed', 'interrupted', 'cancelled']);

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v : undefined;
}

/** Last segment of a T3 id, reduced to [A-Za-z0-9_-] (ids are long URIs with ':' and '%'). */
export function shortId(raw: string): string {
  const last = raw.split(':').filter(Boolean).pop() ?? raw;
  return last.replace(/[^A-Za-z0-9_-]/g, '_').slice(-64) || 'x';
}

/** Rows of the two queries -> threads. Exported for tests. */
export function toThreads(threadRows: unknown[], subRows: unknown[], providerNames: Record<string, string> = {}): T3Thread[] {
  const subs = new Map<string, { id: string; title?: string }[]>();
  for (const r of subRows as Record<string, unknown>[]) {
    const thread = str(r.thread);
    const id = str(r.child) ?? str(r.id);
    if (!thread || !id) continue;
    const list = subs.get(thread) ?? [];
    list.push({ id: shortId(id), title: str(r.title) });
    subs.set(thread, list);
  }
  const out: T3Thread[] = [];
  for (const r of threadRows as Record<string, unknown>[]) {
    const id = str(r.id);
    if (!id) continue;
    const instance = str(r.instance);
    const run = str(r.run) as T3RunStatus | undefined;
    out.push({
      id,
      title: str(r.title) ?? 'T3 thread',
      project: str(r.project),
      provider: instance ? (providerNames[instance] ?? instance) : undefined,
      model: str(r.model),
      nativeSessionId: str(r.driver) === 'claudeAgent' ? str(r.native) : undefined,
      run: run && RUN_STATUSES.has(run) ? run : undefined,
      pendingRequests: Number(r.pending) || 0,
      subagents: subs.get(id) ?? [],
    });
  }
  return out;
}

function readProviderNames(settingsPath: string | undefined): Record<string, string> {
  if (!settingsPath) return {};
  try {
    const s = JSON.parse(fs.readFileSync(settingsPath, 'utf8')) as { providerInstances?: Record<string, { displayName?: unknown }> };
    const names: Record<string, string> = {};
    for (const [id, v] of Object.entries(s.providerInstances ?? {})) {
      if (typeof v?.displayName === 'string' && v.displayName.trim()) names[id] = v.displayName.trim();
    }
    return names;
  } catch {
    return {};
  }
}

async function openDb(dbPath: string): Promise<SqliteDb> {
  const { DatabaseSync } = (await import('node:sqlite')) as unknown as {
    DatabaseSync: new (p: string, o: { readOnly: boolean }) => SqliteDb;
  };
  return new DatabaseSync(dbPath, { readOnly: true });
}

export interface T3Source {
  stop(): void;
  pollOnce(): Promise<void>;
  /** Thread id of a Claude Code session_id, when that session is a T3 thread. */
  threadForSession(sessionId: string): string | undefined;
}

export function startT3Source(
  opts: T3SourceOptions,
  sink: (envelope: T3Envelope) => void,
  logger: Logger,
  hooks: { active(threadId: string): boolean; aliased(sessionId: string, threadId: string): void },
  readThreads?: () => Promise<T3Thread[]>,
): T3Source {
  const tracker = new T3Tracker();
  const sessions = new Map<string, string>();
  let names: Record<string, string> = {};
  let namesAt = 0;
  let stopped = false;
  let warned = false;
  let timer: NodeJS.Timeout | undefined;

  const read =
    readThreads ??
    (async () => {
      if (Date.now() - namesAt > 60_000) {
        names = readProviderNames(opts.settingsPath);
        namesAt = Date.now();
      }
      const db = await openDb(opts.dbPath);
      try {
        return toThreads(db.prepare(THREADS_SQL).all(), db.prepare(SUBAGENTS_SQL).all(), names);
      } finally {
        db.close();
      }
    });

  const pollOnce = async (): Promise<void> => {
    let threads: T3Thread[];
    try {
      threads = await read();
      if (warned) logger.info('t3: reading threads again');
      warned = false;
    } catch (err) {
      if (!warned) logger.warn(`t3: could not read threads (${(err as Error).message})`);
      warned = true;
      return;
    }
    for (const t of threads) {
      if (!t.nativeSessionId || sessions.get(t.nativeSessionId) === t.id) continue;
      sessions.set(t.nativeSessionId, t.id);
      hooks.aliased(t.nativeSessionId, t.id);
    }
    for (const e of tracker.update(threads, Date.now(), (id) => hooks.active(id))) {
      try {
        sink(e);
      } catch {
        logger.warn('t3: failed to ingest an event (ignored)');
      }
    }
  };

  const loop = async () => {
    if (stopped) return;
    await pollOnce();
    if (!stopped) {
      timer = setTimeout(loop, opts.intervalMs ?? 5000);
      timer.unref();
    }
  };
  void loop();
  logger.info(`t3: reading threads from ${opts.dbPath} every ${Math.round((opts.intervalMs ?? 5000) / 1000)}s`);

  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
    pollOnce,
    threadForSession: (sessionId) => sessions.get(sessionId),
  };
}

/** T3 options from AGENT_OFFICE_T3_* environment variables. On by default when the T3 Code database exists. */
export function t3OptionsFromEnv(env: NodeJS.ProcessEnv = process.env): T3SourceOptions | undefined {
  if (/^(0|off|false|no)$/i.test(env.AGENT_OFFICE_T3?.trim() ?? '')) return undefined;
  const home = env.AGENT_OFFICE_T3_HOME?.trim() || path.join(os.homedir(), '.t3', 'userdata');
  const dbPath = env.AGENT_OFFICE_T3_DB?.trim() || path.join(home, 'statev2.sqlite');
  if (!fs.existsSync(dbPath)) return undefined;
  const interval = Number(env.AGENT_OFFICE_T3_INTERVAL_MS);
  return {
    dbPath,
    settingsPath: path.join(home, 'settings.json'),
    intervalMs: Number.isInteger(interval) && interval >= 1000 ? interval : undefined,
  };
}
