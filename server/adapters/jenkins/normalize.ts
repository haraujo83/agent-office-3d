/**
 * Jenkins adapter: IngestEnvelope -> NormalizedEvent[].
 *
 * Payloads come from the built-in poller (server/sources/jenkins.ts), which
 * reads the Jenkins JSON API, but anything able to POST to
 * /api/events/jenkins can send them too, so every field is re-validated here.
 *
 * Model: the Jenkins agent node is a main agent ("Jenkins"); every build is a
 * subagent of it, named after its job, alive while the build runs.
 *
 *   node.online      -> session.start (main, named "Jenkins")
 *   node.idle        -> notification idle_prompt (main back to available)
 *   node.offline     -> session.end
 *   build.start      -> subagent.start (detail: "#N · card · agent")
 *   build.heartbeat  -> tool.end (silent, keeps a long build from going "unknown")
 *   build.end        -> SUCCESS/UNSTABLE/NOT_BUILT: subagent.stop
 *                       ABORTED: tool.error with isInterrupt (warning, not a failure)
 *                       FAILURE: turn.error (errorKind build_failure)
 *   build.dismiss    -> subagent.stop (a failed build leaves the office)
 */
import type { NormalizedEvent } from '../../../shared/protocol.ts';
import { cleanString, MAX_CLOCK_SKEW_MS } from '../claude-code/normalize.ts';

export const JENKINS_NODE_NAME = 'Jenkins';
export const JENKINS_PROJECT = 'jenkins';

const RE_NODE = /^[A-Za-z0-9_-]{1,64}$/;
const RE_JOB = /^[A-Za-z0-9_.-]{1,100}$/;
const RESULTS = new Set(['SUCCESS', 'UNSTABLE', 'FAILURE', 'ABORTED', 'NOT_BUILT']);

type Obj = Record<string, unknown>;

function isPlainObject(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Subagent id of a build: job name with characters outside [A-Za-z0-9_-] replaced, plus the number. */
export function buildAgentId(job: string, number: number): string {
  return `${job.replace(/[^A-Za-z0-9_-]/g, '_')}-${number}`.slice(0, 128);
}

/** Short label for a build: "#N · HS7-123 · claude" from the run-job.ps1 description. */
export function buildDetail(number: number, description: unknown): string {
  const parts = [`#${number}`];
  const text = cleanString(description, 500);
  if (text) {
    const card = /\b(?:HS7|FSD)-\d{1,6}\b/.exec(text);
    if (card) parts.push(card[0]);
    const agent = /\bagente\s+([A-Za-z0-9_.-]{1,40})/i.exec(text);
    if (agent) parts.push(agent[1]);
    const version = /\bvers(?:ão|ao)\s+(\d{1,4}\.\d{1,4}\.\d{1,6})\b/i.exec(text);
    if (version) parts.push(`v${version[1]}`);
  }
  return parts.join(' · ');
}

export function normalizeJenkins(body: unknown, receivedAt: number): NormalizedEvent[] {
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
    const node = typeof p.node === 'string' && RE_NODE.test(p.node) ? p.node : undefined;
    if (!node) return [];

    const base: NormalizedEvent = {
      provider: 'jenkins',
      kind: 'session.start',
      ts,
      sessionId: node,
      projectName: JENKINS_PROJECT,
    };
    if (body.source === 'simulator') base.simulated = true;

    switch (p.event) {
      case 'node.online':
        return [{ ...base, kind: 'session.start', agentName: JENKINS_NODE_NAME, agentRole: `Jenkins agent (${node})` }];
      case 'node.idle':
        return [{ ...base, kind: 'notification', notificationType: 'idle_prompt' }];
      case 'node.offline':
        return [{ ...base, kind: 'session.end', reason: 'offline' }];
    }

    const job = typeof p.job === 'string' && RE_JOB.test(p.job) ? p.job : undefined;
    const number = typeof p.number === 'number' && Number.isInteger(p.number) && p.number > 0 ? p.number : undefined;
    if (!job || number === undefined) return [];
    const build: NormalizedEvent = { ...base, agentId: buildAgentId(job, number), agentType: job };

    switch (p.event) {
      case 'build.start':
        return [{ ...build, kind: 'subagent.start', agentName: job, agentRole: job, detail: buildDetail(number, p.description) }];
      case 'build.heartbeat':
        return [{ ...build, kind: 'tool.end' }];
      case 'build.dismiss':
        return [{ ...build, kind: 'subagent.stop', reason: 'dismissed' }];
      case 'build.end': {
        const result = typeof p.result === 'string' && RESULTS.has(p.result) ? p.result : undefined;
        if (!result) return [];
        if (result === 'FAILURE') return [{ ...build, kind: 'turn.error', errorKind: 'build_failure' }];
        if (result === 'ABORTED') return [{ ...build, kind: 'tool.error', isInterrupt: true, toolName: 'build' }];
        return [{ ...build, kind: 'subagent.stop', reason: result.toLowerCase() }];
      }
      default:
        return [];
    }
  } catch {
    return [];
  }
}
