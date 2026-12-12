import { afterEach, describe, expect, it } from 'vitest';
import { startServer, type RunningServer } from '../server/app.ts';
import { getAdapter } from '../server/adapters/index.ts';
import { normalizeDocker } from '../server/adapters/docker/index.ts';
import { DockerTracker, dockerOptionsFromEnv, healthOf, imageLabel, type DockerContainer, type DockerEnvelope } from '../server/sources/docker.ts';
import { OfficeEngine } from '../shared/engine.ts';

const NOW = 1_780_000_000_000;
const ID = '9087825bf2d9aaaabbbbccccddddeeeeffff000011112222333344445555666';

function c(over: Partial<DockerContainer> = {}): DockerContainer {
  return {
    Id: ID,
    Names: ['/hs7-jenkins'],
    Image: 'haraujo83/jenkins-local:lts-jdk25',
    State: 'running',
    Status: 'Up 14 hours',
    Labels: { 'com.docker.compose.project': 'jenkins', 'com.docker.compose.service': 'jenkins' },
    ...over,
  };
}

function events(list: DockerEnvelope[]): string[] {
  return list.map((e) => e.payload.event);
}

describe('docker status parsing', () => {
  it.each([
    ['running', 'Up 4 hours', 'healthy'],
    ['running', 'Up 14 hours (healthy)', 'healthy'],
    ['running', 'Up 5 seconds (health: starting)', 'starting'],
    ['running', 'Up 2 minutes (unhealthy)', 'unhealthy'],
    ['restarting', 'Restarting (1) 3 seconds ago', 'starting'],
    ['exited', 'Exited (0) 2 minutes ago', 'stopped'],
    ['exited', 'Exited (255) 4 weeks ago', 'failed'],
    ['dead', 'Dead', 'failed'],
    ['created', 'Created', 'stopped'],
  ])('%s / %s is %s', (State, Status, health) => {
    expect(healthOf({ Id: ID, State, Status })).toBe(health);
  });

  it('shortens image names', () => {
    expect(imageLabel(c())).toBe('jenkins-local:lts-jdk25');
    expect(imageLabel(c({ Image: 'public.ecr.aws/supabase/kong:2.8.1' }))).toBe('kong:2.8.1');
    expect(imageLabel(c({ Image: 'sha256:1d8aba38', Labels: { 'com.docker.compose.service': 'fotos' } }))).toBe('fotos');
  });
});

describe('docker tracker', () => {
  it('shows running containers only, not ones that stopped before', () => {
    const t = new DockerTracker();
    expect(events(t.update([c(), c({ Id: 'a'.repeat(64), State: 'exited', Status: 'Exited (255) 4 weeks ago' })], NOW))).toEqual([
      'container.up',
    ]);
  });

  it('follows health check, failure, recovery and removal', () => {
    const t = new DockerTracker();
    expect(events(t.update([c({ Status: 'Up 1 second (health: starting)' })], NOW))).toEqual(['container.up', 'container.starting']);
    expect(events(t.update([c({ Status: 'Up 30 seconds (healthy)' })], NOW + 1))).toEqual(['container.ready']);
    expect(events(t.update([c({ Status: 'Up 2 minutes (unhealthy)' })], NOW + 2))).toEqual(['container.unhealthy']);
    expect(events(t.update([c({ Status: 'Up 3 minutes (healthy)' })], NOW + 3))).toEqual(['container.recovered']);
    expect(events(t.update([c({ State: 'exited', Status: 'Exited (137) 1 second ago' })], NOW + 4))).toEqual(['container.exit']);
    expect(events(t.update([c({ State: 'exited', Status: 'Exited (137) 1 minute ago' })], NOW + 5))).toEqual([]);
    expect(events(t.update([], NOW + 6))).toEqual(['container.stop']);
  });

  it('ends a container stopped cleanly', () => {
    const t = new DockerTracker();
    t.update([c()], NOW);
    expect(events(t.update([c({ State: 'exited', Status: 'Exited (0) 1 second ago' })], NOW + 1))).toEqual(['container.stop']);
  });

  it('keeps long running containers alive and honors the ignore pattern', () => {
    const t = new DockerTracker(/^tv-/);
    t.update([c(), c({ Id: 'b'.repeat(64), Names: ['/tv-fotos'] })], NOW);
    expect(events(t.update([c()], NOW + 2 * 60 * 60_000))).toEqual(['container.meta']);
  });
});

describe('docker adapter and engine', () => {
  it('is registered and rejects bad ids', () => {
    expect(getAdapter('docker')?.id).toBe('docker');
    expect(normalizeDocker({ v: 1, source: 'hook', ts: NOW, payload: { event: 'container.up', id: '../x' } }, NOW)).toEqual([]);
  });

  it('shows a container named after itself, grouped by compose project', () => {
    const engine = new OfficeEngine({}, () => NOW);
    const t = new DockerTracker();
    const feed = (list: DockerEnvelope[]) => list.flatMap((e) => normalizeDocker(e, NOW)).forEach((e) => engine.ingest(e));
    feed(t.update([c()], NOW));
    const key = `docker:${ID.slice(0, 12)}`;
    expect(engine.getAgent(key)).toMatchObject({ name: 'hs7-jenkins', role: 'jenkins-local:lts-jdk25', projectName: 'jenkins', state: 'available' });
    feed(t.update([c({ Status: 'Up 2 minutes (unhealthy)' })], NOW + 1));
    expect(engine.getAgent(key)?.state).toBe('error');
    feed(t.update([c({ Status: 'Up 3 minutes (healthy)' })], NOW + 2));
    expect(engine.getAgent(key)?.state).toBe('available');
    feed(t.update([], NOW + 3));
    expect(engine.getAgent(key)?.state).toBe('disconnected');
  });

  it('reads options from env', () => {
    expect(dockerOptionsFromEnv({}, 'win32')?.socketPath).toBe('\\\\.\\pipe\\docker_engine');
    expect(dockerOptionsFromEnv({}, 'linux')?.socketPath).toBe('/var/run/docker.sock');
    expect(dockerOptionsFromEnv({ AGENT_OFFICE_DOCKER: 'off' })).toBeUndefined();
    expect(() => dockerOptionsFromEnv({ AGENT_OFFICE_DOCKER_IGNORE: '(' })).toThrow();
  });
});

describe('docker in the server', () => {
  let server: RunningServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('polls the containers and shows them', async () => {
    server = await startServer({
      port: 0,
      token: 'a'.repeat(48),
      staticDir: null,
      quiet: true,
      docker: { socketPath: 'unused', intervalMs: 60_000 },
      dockerRead: async () => [c()],
    });
    for (let i = 0; i < 50 && !server.engine.getAgent(`docker:${ID.slice(0, 12)}`); i++) await new Promise((r) => setTimeout(r, 20));
    expect(server.engine.getAgent(`docker:${ID.slice(0, 12)}`)?.name).toBe('hs7-jenkins');
  });
});
