/**
 * Docker source: polls the Docker Engine API (GET /containers/json?all=1 over the
 * local socket / named pipe) and turns container transitions into Docker adapter
 * envelopes (server/adapters/docker/normalize.ts).
 *
 * Read: id, name, image, state, status line (health, exit code) and the compose
 * project / service labels. Environment, mounts, logs and commands are never read.
 */
import http from 'node:http';
import type { Logger } from '../core/log.ts';

export interface DockerSourceOptions {
  /** Socket or named pipe of the Docker Engine. */
  socketPath: string;
  /** Poll interval in ms. Default 10000. */
  intervalMs?: number;
  /** Containers whose name matches are ignored. */
  ignore?: RegExp;
}

/** Subset of a /containers/json item. */
export interface DockerContainer {
  Id: string;
  Names?: string[];
  Image?: string;
  State?: string;
  Status?: string;
  Labels?: Record<string, string>;
}

export type DockerPayload = Record<string, unknown> & { event: string; id: string };
export interface DockerEnvelope {
  v: 1;
  source: 'hook';
  ts: number;
  payload: DockerPayload;
}

/** Below the engine's 3 h inactivity removal. */
const KEEPALIVE_MS = 2 * 60 * 60_000;

type Health = 'healthy' | 'starting' | 'unhealthy' | 'failed' | 'stopped';

/** Health of a container from its state and status line ("Up 3 hours (healthy)", "Exited (1) 2 minutes ago"). */
export function healthOf(c: DockerContainer): Health {
  const state = c.State ?? '';
  const status = c.Status ?? '';
  if (state === 'running') {
    if (/\(unhealthy\)/.test(status)) return 'unhealthy';
    if (/\(health: starting\)/.test(status)) return 'starting';
    return 'healthy';
  }
  if (state === 'restarting') return 'starting';
  if (state === 'exited' || state === 'dead') {
    const code = /Exited \((-?\d+)\)/.exec(status);
    return state === 'dead' || (code && code[1] !== '0') ? 'failed' : 'stopped';
  }
  return 'stopped';
}

/** Short image name: no registry, no digest; the compose service when the image is only a sha. */
export function imageLabel(c: DockerContainer): string | undefined {
  const image = c.Image ?? '';
  if (!image || image.startsWith('sha256:')) return c.Labels?.['com.docker.compose.service'];
  return image.split('@')[0].split('/').pop();
}

interface Tracked {
  health: Health;
  lastEmit: number;
  name?: string;
  image?: string;
  project?: string;
}

/** Pure state machine: feed it each poll's container list, get envelopes back. */
export class DockerTracker {
  private containers = new Map<string, Tracked>();
  private lastTs = 0;

  constructor(private readonly ignore?: RegExp) {}

  private emit(out: DockerEnvelope[], id: string, t: Tracked, event: string, now: number): void {
    this.lastTs = Math.max(this.lastTs, now);
    t.lastEmit = now;
    out.push({ v: 1, source: 'hook', ts: this.lastTs, payload: { event, id, name: t.name, image: t.image, project: t.project } });
  }

  update(list: DockerContainer[], now: number): DockerEnvelope[] {
    const out: DockerEnvelope[] = [];
    const seen = new Set<string>();
    for (const c of list) {
      if (!c || typeof c.Id !== 'string' || !/^[a-f0-9]{12,64}$/.test(c.Id)) continue;
      const id = c.Id.slice(0, 12);
      const name = (c.Names?.[0] ?? '').replace(/^\//, '') || id;
      if (this.ignore?.test(name)) continue;
      const health = healthOf(c);
      let t = this.containers.get(id);
      if (!t) {
        if (health === 'stopped' || health === 'failed') continue;
        t = { health, lastEmit: now, name, image: imageLabel(c), project: c.Labels?.['com.docker.compose.project'] };
        this.containers.set(id, t);
        this.emit(out, id, t, 'container.up', now);
        if (health === 'starting') this.emit(out, id, t, 'container.starting', now);
        if (health === 'unhealthy') this.emit(out, id, t, 'container.unhealthy', now);
        seen.add(id);
        continue;
      }
      seen.add(id);
      t.name = name;
      if (health !== t.health) {
        const before = t.health;
        t.health = health;
        if (health === 'stopped') {
          this.containers.delete(id);
          this.emit(out, id, t, 'container.stop', now);
          continue;
        }
        if (health === 'healthy') this.emit(out, id, t, before === 'starting' ? 'container.ready' : 'container.recovered', now);
        else if (health === 'starting') this.emit(out, id, t, 'container.starting', now);
        else if (health === 'unhealthy') this.emit(out, id, t, 'container.unhealthy', now);
        else if (health === 'failed') this.emit(out, id, t, 'container.exit', now);
      } else if (health !== 'failed' && now - t.lastEmit >= KEEPALIVE_MS) {
        this.emit(out, id, t, 'container.meta', now);
      }
    }
    for (const [id, t] of [...this.containers]) {
      if (seen.has(id)) continue;
      this.containers.delete(id);
      this.emit(out, id, t, 'container.stop', now);
    }
    return out;
  }
}

function getJson(socketPath: string, pathname: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const req = http.get({ socketPath, path: pathname, timeout: 5000, headers: { Host: 'docker' } }, (res) => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (d: Buffer) => {
        size += d.length;
        if (size > 8 * 1024 * 1024) req.destroy(new Error('response too large'));
        else chunks.push(d);
      });
      res.on('end', () => {
        if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch (err) {
          reject(err as Error);
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

export interface DockerSource {
  stop(): void;
  pollOnce(): Promise<void>;
}

export function startDockerSource(
  opts: DockerSourceOptions,
  sink: (envelope: DockerEnvelope) => void,
  logger: Logger,
  readContainers: () => Promise<DockerContainer[]> = async () => {
    const body = await getJson(opts.socketPath, '/containers/json?all=1');
    return Array.isArray(body) ? (body as DockerContainer[]) : [];
  },
): DockerSource {
  const tracker = new DockerTracker(opts.ignore);
  let stopped = false;
  let warned = false;
  let timer: NodeJS.Timeout | undefined;

  const pollOnce = async (): Promise<void> => {
    let list: DockerContainer[];
    try {
      list = await readContainers();
      if (warned) logger.info('docker: reachable again');
      warned = false;
    } catch (err) {
      if (!warned) logger.warn(`docker: could not list containers (${(err as Error).message})`);
      warned = true;
      return;
    }
    for (const e of tracker.update(list, Date.now())) {
      try {
        sink(e);
      } catch {
        logger.warn('docker: failed to ingest an event (ignored)');
      }
    }
  };

  const loop = async () => {
    if (stopped) return;
    await pollOnce();
    if (!stopped) {
      timer = setTimeout(loop, opts.intervalMs ?? 10_000);
      timer.unref();
    }
  };
  void loop();
  logger.info(`docker: polling ${opts.socketPath} every ${Math.round((opts.intervalMs ?? 10_000) / 1000)}s`);

  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
    pollOnce,
  };
}

/** Docker options from AGENT_OFFICE_DOCKER_* environment variables. On by default. */
export function dockerOptionsFromEnv(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): DockerSourceOptions | undefined {
  if (/^(0|off|false|no)$/i.test(env.AGENT_OFFICE_DOCKER?.trim() ?? '')) return undefined;
  const socketPath =
    env.AGENT_OFFICE_DOCKER_SOCKET?.trim() || (platform === 'win32' ? '\\\\.\\pipe\\docker_engine' : '/var/run/docker.sock');
  const interval = Number(env.AGENT_OFFICE_DOCKER_INTERVAL_MS);
  const pattern = env.AGENT_OFFICE_DOCKER_IGNORE?.trim();
  let ignore: RegExp | undefined;
  try {
    ignore = pattern ? new RegExp(pattern) : undefined;
  } catch {
    throw new Error(`AGENT_OFFICE_DOCKER_IGNORE is not a valid regex: ${pattern}`);
  }
  return {
    socketPath,
    intervalMs: Number.isInteger(interval) && interval >= 1000 ? interval : undefined,
    ignore,
  };
}
