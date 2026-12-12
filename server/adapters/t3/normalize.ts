/**
 * T3 Code adapter: IngestEnvelope -> NormalizedEvent[].
 *
 * Payloads come from the built-in reader (server/sources/t3.ts), which reads the
 * T3 Code state database. Each unsettled thread is a main agent named after the
 * thread title; native subagents of the thread are its subagents.
 *
 *   thread.open     -> session.start
 *   thread.meta     -> meta (title / provider / project refresh, keepalive)
 *   thread.close    -> session.end (thread settled, archived or deleted)
 *   run.start       -> prompt.submit
 *   run.end         -> completed: turn.stop; failed: turn.error (run_failed);
 *                      interrupted / cancelled: tool.error with isInterrupt
 *   request.open    -> permission.request (the thread waits for the user)
 *   request.close   -> tool.end
 *   heartbeat       -> tool.end (silent, keeps a long run from going "unknown")
 *   sub.start/stop  -> subagent.start / subagent.stop
 */
import type { NormalizedEvent } from '../../../shared/protocol.ts';
import { cleanString, MAX_CLOCK_SKEW_MS } from '../claude-code/normalize.ts';

const RE_ID = /^[A-Za-z0-9_-]{1,128}$/;

type Obj = Record<string, unknown>;

function isPlainObject(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function normalizeT3(body: unknown, receivedAt: number): NormalizedEvent[] {
  try {
    if (!isPlainObject(body) || body.v !== 1) return [];
    if (body.source !== 'hook' && body.source !== 'simulator') return [];
    if (!isPlainObject(body.payload)) return [];
    const now = Number.isFinite(receivedAt) ? receivedAt : Date.now();
    const ts =
      typeof body.ts === 'number' && Number.isFinite(body.ts) && Math.abs(body.ts - now) <= MAX_CLOCK_SKEW_MS
        ? body.ts
        : now;
    const p = body.payload;
    const thread = typeof p.thread === 'string' && RE_ID.test(p.thread) ? p.thread : undefined;
    if (!thread) return [];

    const main: NormalizedEvent = { provider: 't3', kind: 'meta', ts, sessionId: thread };
    const title = cleanString(p.title, 80);
    if (title) main.agentName = title;
    const role = cleanString(p.provider, 60);
    if (role) main.agentRole = role;
    const project = cleanString(p.project, 80);
    if (project) main.projectName = project;
    const model = cleanString(p.model, 100);
    if (model) main.model = model;
    if (body.source === 'simulator') main.simulated = true;

    switch (p.event) {
      case 'thread.open':
        return [{ ...main, kind: 'session.start' }];
      case 'thread.meta':
        return [{ ...main, kind: 'meta' }];
      case 'thread.close':
        return [{ ...main, kind: 'session.end', reason: 'settled' }];
      case 'run.start':
        return [{ ...main, kind: 'prompt.submit' }];
      case 'heartbeat':
      case 'request.close':
        return [{ ...main, kind: 'tool.end' }];
      case 'request.open':
        return [{ ...main, kind: 'permission.request' }];
      case 'run.end':
        if (p.result === 'failed') return [{ ...main, kind: 'turn.error', errorKind: 'run_failed' }];
        if (p.result === 'interrupted' || p.result === 'cancelled') {
          return [{ ...main, kind: 'tool.error', isInterrupt: true, toolName: 'run' }];
        }
        return [{ ...main, kind: 'turn.stop' }];
      case 'sub.start':
      case 'sub.stop': {
        const sub = typeof p.sub === 'string' && RE_ID.test(p.sub) ? p.sub : undefined;
        if (!sub) return [];
        const ev: NormalizedEvent = {
          provider: 't3',
          kind: p.event === 'sub.start' ? 'subagent.start' : 'subagent.stop',
          ts,
          sessionId: thread,
          agentId: sub,
        };
        const subTitle = cleanString(p.subTitle, 80);
        if (subTitle) {
          ev.agentName = subTitle;
          ev.detail = subTitle;
        }
        if (body.source === 'simulator') ev.simulated = true;
        return [ev];
      }
      default:
        return [];
    }
  } catch {
    return [];
  }
}
