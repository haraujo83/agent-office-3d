/**
 * Jenkins source: polls the Jenkins JSON API and turns build transitions into
 * Jenkins adapter envelopes (server/adapters/jenkins/normalize.ts).
 *
 * Only job names, build numbers, results, timestamps and the build description
 * (reduced by the adapter to card / agent / version) are read. Logs, parameters
 * and console output are never fetched.
 */
import type { Logger } from '../core/log.ts';

export interface JenkinsSourceOptions {
  /** Base URL, e.g. http://localhost:8082 */
  url: string;
  user?: string;
  token?: string;
  /** Extra request headers (e.g. Cloudflare Access service token). */
  headers?: Record<string, string>;
  /** Name of the agent node shown in the office. Default "windows". */
  node?: string;
  /** Poll interval in ms. Default 5000. */
  intervalMs?: number;
  /** Jobs whose name matches are ignored (e.g. scheduled watchers). */
  ignore?: RegExp;
  /** How long a failed build stays in the office before leaving. Default 10 min. */
  failedLingerMs?: number;
}

export interface JenkinsBuild {
  number: number;
  building: boolean;
  result: string | null;
  timestamp: number;
  duration: number;
  description: string | null;
}

export interface JenkinsJob {
  name: string;
  builds?: JenkinsBuild[];
}

export type JenkinsPayload = Record<string, unknown> & { event: string };
export interface JenkinsEnvelope {
  v: 1;
  source: 'hook';
  ts: number;
  payload: JenkinsPayload;
}

const HEARTBEAT_MS = 60_000;
/** Below the engine's 3 h inactivity removal: re-announce the node before it can be removed. */
const NODE_REANNOUNCE_MS = 2 * 60 * 60_000;
const OFFLINE_AFTER_FAILURES = 3;
const TREE = 'jobs[name,builds[number,building,result,timestamp,duration,description]{0,5}]';

interface Running {
  job: string;
  number: number;
  lastBeat: number;
}

/**
 * Pure state machine: feed it each poll's job list, get envelopes back.
 * Exported separately from the timer so it can be tested without HTTP.
 */
export class JenkinsTracker {
  private lastNumber = new Map<string, number>();
  private running = new Map<string, Running>();
  private failed = new Map<string, { job: string; number: number; at: number }>();
  private online = false;
  private lastEmit = 0;
  private failures = 0;
  private readonly node: string;
  private readonly ignore?: RegExp;
  private readonly failedLingerMs: number;

  constructor(opts: Pick<JenkinsSourceOptions, 'node' | 'ignore' | 'failedLingerMs'> = {}) {
    this.node = opts.node ?? 'windows';
    this.ignore = opts.ignore;
    this.failedLingerMs = opts.failedLingerMs ?? 10 * 60_000;
  }

  /** Timestamps never go backwards: the engine ignores state changes older than the current state. */
  private env(ts: number, payload: JenkinsPayload): JenkinsEnvelope {
    this.lastEmit = Math.max(this.lastEmit, ts);
    return { v: 1, source: 'hook', ts: this.lastEmit, payload: { ...payload, node: this.node } };
  }

  private ensureOnline(out: JenkinsEnvelope[], now: number): void {
    if (this.online && now - this.lastEmit < NODE_REANNOUNCE_MS) return;
    this.online = true;
    out.push(this.env(now, { event: 'node.online' }));
  }

  update(jobs: JenkinsJob[], now: number): JenkinsEnvelope[] {
    const out: JenkinsEnvelope[] = [];
    const firstPoll = this.lastNumber.size === 0 && this.running.size === 0 && !this.online;
    this.failures = 0;
    this.ensureOnline(out, now);
    let endedBad = false;
    const seenRunning = new Set<string>();

    for (const job of jobs) {
      if (!job || typeof job.name !== 'string') continue;
      if (this.ignore?.test(job.name)) continue;
      const builds = [...(job.builds ?? [])].filter((b) => b && Number.isInteger(b.number)).sort((a, b) => a.number - b.number);
      const known = this.lastNumber.get(job.name);
      for (const b of builds) {
        const key = `${job.name}#${b.number}`;
        const isRunning = this.running.has(key);
        const isNew = known !== undefined && b.number > known;
        if (b.building) {
          seenRunning.add(key);
          if (!isRunning && (isNew || known === undefined || firstPoll)) {
            this.dismissFailed(out, job.name, now);
            out.push(this.env(b.timestamp || now, { event: 'build.start', job: job.name, number: b.number, description: b.description }));
            this.running.set(key, { job: job.name, number: b.number, lastBeat: now });
          } else if (isRunning) {
            const r = this.running.get(key)!;
            if (now - r.lastBeat >= HEARTBEAT_MS) {
              out.push(this.env(now, { event: 'build.heartbeat', job: job.name, number: b.number }));
              r.lastBeat = now;
            }
          }
        } else if (isRunning || (isNew && !firstPoll)) {
          if (!isRunning) {
            this.dismissFailed(out, job.name, now);
            out.push(this.env(b.timestamp || now, { event: 'build.start', job: job.name, number: b.number, description: b.description }));
          }
          this.running.delete(key);
          const result = b.result ?? 'NOT_BUILT';
          const endTs = b.timestamp && b.duration ? b.timestamp + b.duration : now;
          out.push(this.env(Math.min(Math.max(endTs, b.timestamp || 0), now), { event: 'build.end', job: job.name, number: b.number, result }));
          if (result === 'FAILURE') this.failed.set(job.name, { job: job.name, number: b.number, at: now });
          if (result === 'FAILURE' || result === 'ABORTED') endedBad = true;
        }
      }
      const max = builds.length ? builds[builds.length - 1].number : 0;
      this.lastNumber.set(job.name, Math.max(known ?? 0, max));
    }

    for (const [key, r] of [...this.running]) {
      if (seenRunning.has(key)) continue;
      if (this.ignore?.test(r.job)) continue;
      const stillListed = jobs.some((j) => j.name === r.job && (j.builds ?? []).some((b) => b.number === r.number));
      if (!stillListed) {
        this.running.delete(key);
        out.push(this.env(now, { event: 'build.end', job: r.job, number: r.number, result: 'ABORTED' }));
        endedBad = true;
      }
    }

    for (const [job, f] of [...this.failed]) {
      if (now - f.at >= this.failedLingerMs) this.dismissFailed(out, job, now);
    }

    if (endedBad && this.running.size === 0) out.push(this.env(now, { event: 'node.idle' }));
    return out;
  }

  /** A poll failed. After a few in a row the node goes offline. */
  fail(now: number): JenkinsEnvelope[] {
    this.failures += 1;
    if (!this.online || this.failures < OFFLINE_AFTER_FAILURES) return [];
    this.online = false;
    this.running.clear();
    this.failed.clear();
    this.lastNumber.clear();
    return [this.env(now, { event: 'node.offline' })];
  }

  private dismissFailed(out: JenkinsEnvelope[], job: string, now: number): void {
    const f = this.failed.get(job);
    if (!f) return;
    this.failed.delete(job);
    out.push(this.env(now, { event: 'build.dismiss', job: f.job, number: f.number }));
  }
}

export interface JenkinsSource {
  stop(): void;
  /** Run one poll now (tests). */
  pollOnce(): Promise<void>;
}

export function startJenkinsSource(
  opts: JenkinsSourceOptions,
  sink: (envelope: JenkinsEnvelope) => void,
  logger: Logger,
  fetchImpl: typeof fetch = fetch,
): JenkinsSource {
  const tracker = new JenkinsTracker(opts);
  const base = opts.url.replace(/\/+$/, '');
  const headers: Record<string, string> = { Accept: 'application/json', ...(opts.headers ?? {}) };
  if (opts.user && opts.token) {
    headers.Authorization = 'Basic ' + Buffer.from(`${opts.user}:${opts.token}`).toString('base64');
  }
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  let warned = false;

  const emit = (list: JenkinsEnvelope[]) => {
    for (const e of list) {
      try {
        sink(e);
      } catch {
        logger.warn('jenkins: failed to ingest an event (ignored)');
      }
    }
  };

  const pollOnce = async (): Promise<void> => {
    try {
      const res = await fetchImpl(`${base}/api/json?tree=${encodeURIComponent(TREE)}`, {
        headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { jobs?: JenkinsJob[] };
      if (warned) logger.info('jenkins: reachable again');
      warned = false;
      emit(tracker.update(Array.isArray(body.jobs) ? body.jobs : [], Date.now()));
    } catch (err) {
      if (!warned) logger.warn(`jenkins: poll failed (${(err as Error).message})`);
      warned = true;
      emit(tracker.fail(Date.now()));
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
  logger.info(`jenkins: polling ${base} every ${Math.round((opts.intervalMs ?? 5000) / 1000)}s`);

  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
    pollOnce,
  };
}

/** Jenkins source options from AGENT_OFFICE_JENKINS_* environment variables, or undefined when not configured. */
export function jenkinsOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): JenkinsSourceOptions | undefined {
  const url = env.AGENT_OFFICE_JENKINS_URL?.trim();
  if (!url) return undefined;
  if (!/^https?:\/\//i.test(url)) throw new Error(`AGENT_OFFICE_JENKINS_URL must be an http(s) URL: ${url}`);
  const headers: Record<string, string> = {};
  if (env.AGENT_OFFICE_JENKINS_CF_ID && env.AGENT_OFFICE_JENKINS_CF_SECRET) {
    headers['CF-Access-Client-Id'] = env.AGENT_OFFICE_JENKINS_CF_ID;
    headers['CF-Access-Client-Secret'] = env.AGENT_OFFICE_JENKINS_CF_SECRET;
  }
  const interval = Number(env.AGENT_OFFICE_JENKINS_INTERVAL_MS);
  const ignore = env.AGENT_OFFICE_JENKINS_IGNORE?.trim();
  return {
    url,
    user: env.AGENT_OFFICE_JENKINS_USER?.trim() || undefined,
    token: env.AGENT_OFFICE_JENKINS_TOKEN?.trim() || undefined,
    headers,
    node: env.AGENT_OFFICE_JENKINS_NODE?.trim() || undefined,
    intervalMs: Number.isInteger(interval) && interval >= 1000 ? interval : undefined,
    ignore: ignore ? new RegExp(ignore) : undefined,
  };
}
