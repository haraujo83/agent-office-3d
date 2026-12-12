import { describe, expect, it } from 'vitest';
import { buildAgentId, buildDetail, normalizeJenkins } from '../server/adapters/jenkins/index.ts';
import { getAdapter, listProviders } from '../server/adapters/index.ts';
import { JenkinsTracker, jenkinsOptionsFromEnv, type JenkinsBuild, type JenkinsEnvelope, type JenkinsJob } from '../server/sources/jenkins.ts';
import { OfficeEngine } from '../shared/engine.ts';

const NOW = 1_780_000_000_000;

function env(payload: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  return { v: 1, source: 'hook', ts: NOW, payload: { node: 'windows', ...payload }, ...extra };
}

function build(number: number, over: Partial<JenkinsBuild> = {}): JenkinsBuild {
  return { number, building: false, result: 'SUCCESS', timestamp: NOW - 60_000, duration: 1000, description: null, ...over };
}

function events(list: JenkinsEnvelope[]): string[] {
  return list.map((e) => `${e.payload.event}${e.payload.job ? ` ${e.payload.job}#${e.payload.number}` : ''}${e.payload.result ? ` ${e.payload.result}` : ''}`);
}

describe('jenkins adapter', () => {
  it('is registered and implemented', () => {
    expect(getAdapter('jenkins')?.id).toBe('jenkins');
    expect(listProviders()).toContain('jenkins');
  });

  it('maps node events to the main agent', () => {
    const [online] = normalizeJenkins(env({ event: 'node.online' }), NOW);
    expect(online).toMatchObject({ provider: 'jenkins', kind: 'session.start', sessionId: 'windows', agentName: 'Jenkins' });
    expect(normalizeJenkins(env({ event: 'node.offline' }), NOW)[0].kind).toBe('session.end');
    expect(normalizeJenkins(env({ event: 'node.idle' }), NOW)[0]).toMatchObject({ kind: 'notification', notificationType: 'idle_prompt' });
  });

  it('maps a build start to a subagent named after the job', () => {
    const [ev] = normalizeJenkins(
      env({ event: 'build.start', job: 'hs7-card', number: 1728, description: 'chamado por: agente claude, card HS7-761, thread t3 abc' }),
      NOW,
    );
    expect(ev).toMatchObject({
      kind: 'subagent.start',
      agentId: 'hs7-card-1728',
      agentName: 'hs7-card',
      detail: '#1728 · HS7-761 · claude',
    });
  });

  it.each([
    ['SUCCESS', 'subagent.stop'],
    ['UNSTABLE', 'subagent.stop'],
    ['FAILURE', 'turn.error'],
    ['ABORTED', 'tool.error'],
  ])('maps result %s to %s', (result, kind) => {
    expect(normalizeJenkins(env({ event: 'build.end', job: 'x', number: 1, result }), NOW)[0].kind).toBe(kind);
  });

  it.each([
    ['bad node', { event: 'node.online', node: '../etc' }],
    ['bad job', { event: 'build.start', job: 'a b<script>', number: 1 }],
    ['bad number', { event: 'build.start', job: 'x', number: -1 }],
    ['bad result', { event: 'build.end', job: 'x', number: 1, result: 'WHATEVER' }],
    ['unknown event', { event: 'rm -rf', job: 'x', number: 1 }],
  ])('rejects %s', (_n, payload) => {
    expect(normalizeJenkins(env(payload), NOW)).toEqual([]);
  });

  it('keeps only card, agent and version from the description', () => {
    expect(buildDetail(7, 'chamado por: agente claude, card HS7-1, thread t3 secret-id ==> versão 1.0.42')).toBe('#7 · HS7-1 · claude · v1.0.42');
    expect(buildDetail(7, null)).toBe('#7');
    expect(buildAgentId('a.b', 3)).toBe('a_b-3');
  });
});

describe('jenkins tracker', () => {
  it('announces the node and only already running builds on the first poll', () => {
    const t = new JenkinsTracker();
    const out = t.update([{ name: 'a', builds: [build(1), build(2, { building: true, result: null })] }], NOW);
    expect(events(out)).toEqual(['node.online', 'build.start a#2']);
  });

  it('follows a build from start to end and catches builds shorter than a poll', () => {
    const t = new JenkinsTracker();
    t.update([{ name: 'a', builds: [build(1)] }], NOW);
    expect(events(t.update([{ name: 'a', builds: [build(1), build(2, { building: true, result: null })] }], NOW + 5000))).toEqual(['build.start a#2']);
    expect(events(t.update([{ name: 'a', builds: [build(1), build(2)] }], NOW + 10_000))).toEqual(['build.end a#2 SUCCESS']);
    expect(events(t.update([{ name: 'a', builds: [build(1), build(2), build(3)] }], NOW + 15_000))).toEqual(['build.start a#3', 'build.end a#3 SUCCESS']);
  });

  it('keeps a failed build until the next build of the job or the linger time', () => {
    const t = new JenkinsTracker({ failedLingerMs: 60_000 });
    t.update([{ name: 'a', builds: [build(1)] }], NOW);
    expect(events(t.update([{ name: 'a', builds: [build(2, { result: 'FAILURE' })] }], NOW + 5000))).toEqual([
      'build.start a#2',
      'build.end a#2 FAILURE',
      'node.idle',
    ]);
    expect(events(t.update([{ name: 'a', builds: [build(3, { building: true, result: null })] }], NOW + 10_000))).toEqual([
      'build.dismiss a#2',
      'build.start a#3',
    ]);
    expect(events(t.update([{ name: 'a', builds: [build(3, { result: 'FAILURE' })] }], NOW + 15_000))).toContain('build.end a#3 FAILURE');
    expect(events(t.update([{ name: 'a', builds: [build(3, { result: 'FAILURE' })] }], NOW + 80_000))).toEqual(['build.dismiss a#3']);
  });

  it('sends a heartbeat for long builds and never sends timestamps backwards', () => {
    const t = new JenkinsTracker();
    const running: JenkinsJob[] = [{ name: 'a', builds: [build(1, { building: true, result: null, timestamp: NOW - 3_600_000 })] }];
    const first = t.update(running, NOW);
    expect(first.every((e) => e.ts >= NOW)).toBe(true);
    expect(events(t.update(running, NOW + 30_000))).toEqual([]);
    expect(events(t.update(running, NOW + 61_000))).toEqual(['build.heartbeat a#1']);
  });

  it('ignores jobs matching the ignore pattern', () => {
    const t = new JenkinsTracker({ ignore: /watch/ });
    expect(events(t.update([{ name: 'hs7-building-watch', builds: [build(1, { building: true, result: null })] }], NOW))).toEqual(['node.online']);
  });

  it('goes offline after repeated poll failures', () => {
    const t = new JenkinsTracker();
    t.update([], NOW);
    expect(t.fail(NOW + 1)).toEqual([]);
    expect(t.fail(NOW + 2)).toEqual([]);
    expect(events(t.fail(NOW + 3))).toEqual(['node.offline']);
  });
});

describe('jenkins in the office engine', () => {
  it('shows the node working while a build runs and back to available after it succeeds', () => {
    const engine = new OfficeEngine({}, () => NOW);
    const t = new JenkinsTracker();
    const feed = (list: JenkinsEnvelope[]) => list.flatMap((e) => normalizeJenkins(e, NOW)).forEach((e) => engine.ingest(e));

    feed(t.update([{ name: 'hs7-card', builds: [build(1)] }], NOW));
    feed(t.update([{ name: 'hs7-card', builds: [build(2, { building: true, result: null, description: 'card HS7-9' })] }], NOW + 1000));
    const node = engine.getAgent('jenkins:windows');
    const job = engine.getAgent('jenkins:windows:hs7-card-2');
    expect(node).toMatchObject({ name: 'Jenkins', state: 'working' });
    expect(job).toMatchObject({ name: 'hs7-card', kind: 'subagent', state: 'working', currentTask: '#2 · HS7-9' });

    feed(t.update([{ name: 'hs7-card', builds: [build(2)] }], NOW + 2000));
    expect(engine.getAgent('jenkins:windows:hs7-card-2')?.state).toBe('done');
    expect(engine.getAgent('jenkins:windows')?.state).toBe('available');
  });

  it('marks a failed build as error and frees the node', () => {
    const engine = new OfficeEngine({}, () => NOW);
    const t = new JenkinsTracker();
    const feed = (list: JenkinsEnvelope[]) => list.flatMap((e) => normalizeJenkins(e, NOW)).forEach((e) => engine.ingest(e));
    feed(t.update([{ name: 'a', builds: [build(1)] }], NOW));
    feed(t.update([{ name: 'a', builds: [build(2, { building: true, result: null })] }], NOW + 1000));
    feed(t.update([{ name: 'a', builds: [build(2, { result: 'FAILURE' })] }], NOW + 2000));
    expect(engine.getAgent('jenkins:windows:a-2')?.state).toBe('error');
    expect(engine.getAgent('jenkins:windows')?.state).toBe('available');
  });
});

describe('jenkins options from env', () => {
  it('is off without a URL and reads credentials and headers', () => {
    expect(jenkinsOptionsFromEnv({})).toBeUndefined();
    const o = jenkinsOptionsFromEnv({
      AGENT_OFFICE_JENKINS_URL: 'http://localhost:8082',
      AGENT_OFFICE_JENKINS_USER: 'automation',
      AGENT_OFFICE_JENKINS_TOKEN: 't',
      AGENT_OFFICE_JENKINS_IGNORE: '-watch$',
    });
    expect(o).toMatchObject({ url: 'http://localhost:8082', user: 'automation', token: 't' });
    expect(o?.ignore?.test('hs7-building-watch')).toBe(true);
    expect(() => jenkinsOptionsFromEnv({ AGENT_OFFICE_JENKINS_URL: 'file:///x' })).toThrow();
  });
});
