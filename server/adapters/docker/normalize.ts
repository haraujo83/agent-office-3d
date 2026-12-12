/**
 * Docker adapter: IngestEnvelope -> NormalizedEvent[].
 *
 * Payloads come from the built-in reader (server/sources/docker.ts), which polls
 * the Docker Engine API. Each running container is a main agent named after the
 * container, with the image as role and the compose project as project.
 *
 *   container.up         -> session.start (available)
 *   container.starting   -> prompt.submit (health check starting, restarting)
 *   container.ready      -> turn.stop (health check passed after starting)
 *   container.recovered  -> session.start (healthy again after unhealthy / exit)
 *   container.unhealthy  -> turn.error (unhealthy)
 *   container.exit       -> turn.error (exit_code): stopped with a non-zero code
 *   container.stop       -> session.end (stopped cleanly or removed)
 *   container.meta       -> meta (keepalive)
 */
import type { NormalizedEvent } from '../../../shared/protocol.ts';
import { cleanString, MAX_CLOCK_SKEW_MS } from '../claude-code/normalize.ts';

const RE_ID = /^[a-f0-9]{12,64}$/;

type Obj = Record<string, unknown>;

function isPlainObject(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function normalizeDocker(body: unknown, receivedAt: number): NormalizedEvent[] {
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
    const id = typeof p.id === 'string' && RE_ID.test(p.id) ? p.id.slice(0, 12) : undefined;
    if (!id) return [];

    const ev: NormalizedEvent = { provider: 'docker', kind: 'meta', ts, sessionId: id, projectName: cleanString(p.project, 80) ?? 'docker' };
    const name = cleanString(p.name, 80);
    if (name) ev.agentName = name;
    const image = cleanString(p.image, 80);
    if (image) ev.agentRole = image;
    if (body.source === 'simulator') ev.simulated = true;

    switch (p.event) {
      case 'container.up':
        return [{ ...ev, kind: 'session.start', reason: 'startup' }];
      case 'container.recovered':
        return [{ ...ev, kind: 'session.start', reason: 'resume' }];
      case 'container.starting':
        return [{ ...ev, kind: 'prompt.submit' }];
      case 'container.ready':
        return [{ ...ev, kind: 'turn.stop' }];
      case 'container.unhealthy':
        return [{ ...ev, kind: 'turn.error', errorKind: 'unhealthy' }];
      case 'container.exit':
        return [{ ...ev, kind: 'turn.error', errorKind: 'exit_code' }];
      case 'container.stop':
        return [{ ...ev, kind: 'session.end', reason: 'stopped' }];
      case 'container.meta':
        return [{ ...ev, kind: 'meta' }];
      default:
        return [];
    }
  } catch {
    return [];
  }
}
