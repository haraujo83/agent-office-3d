import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startServer, type RunningServer } from '../server/app.ts';
import { getAdapter } from '../server/adapters/index.ts';
import { normalizeT3 } from '../server/adapters/t3/index.ts';
import { T3Tracker, shortId, t3OptionsFromEnv, toThreads, type T3Envelope, type T3Thread } from '../server/sources/t3.ts';
import { OfficeEngine } from '../shared/engine.ts';
import { TOKEN_HEADER } from '../shared/protocol.ts';
import { rawRequest } from './helpers/http.ts';
import { makeTempDir } from './helpers/tmp.ts';

const NOW = 1_780_000_000_000;
const TID = '046a543e-edfe-4a98-8e75-4c6c77dfa630';
const SID = '1d741648-066d-493e-b33a-f4337a4cdaea';

function thread(over: Partial<T3Thread> = {}): T3Thread {
  return { id: TID, title: 'HS7-762 Threads', project: 'hs7_jenkins', provider: 'HS7 Claude', pendingRequests: 0, subagents: [], ...over };
}

function events(list: T3Envelope[]): string[] {
  return list.map((e) => `${e.payload.event}${e.payload.result ? ` ${e.payload.result}` : ''}${e.payload.sub ? ` ${e.payload.sub}` : ''}`);
}

function env(payload: Record<string, unknown>) {
  return { v: 1, source: 'hook', ts: NOW, payload: { thread: TID, title: 'HS7-762 Threads', ...payload } };
}

describe('t3 adapter', () => {
  it('is registered', () => {
    expect(getAdapter('t3')?.id).toBe('t3');
  });

  it('names the thread character after the thread title on every event', () => {
    const [ev] = normalizeT3(env({ event: 'run.start', provider: 'HS7 Claude', project: 'hs7_jenkins' }), NOW);
    expect(ev).toMatchObject({ provider: 't3', kind: 'prompt.submit', sessionId: TID, agentName: 'HS7-762 Threads', agentRole: 'HS7 Claude', projectName: 'hs7_jenkins' });
  });

  it.each([
    ['thread.open', 'session.start'],
    ['thread.meta', 'meta'],
    ['thread.close', 'session.end'],
    ['request.open', 'permission.request'],
    ['request.close', 'tool.end'],
    ['heartbeat', 'tool.end'],
  ])('maps %s to %s', (event, kind) => {
    expect(normalizeT3(env({ event }), NOW)[0].kind).toBe(kind);
  });

  it.each([
    ['completed', 'turn.stop'],
    ['failed', 'turn.error'],
    ['interrupted', 'tool.error'],
    ['cancelled', 'tool.error'],
  ])('maps run result %s to %s', (result, kind) => {
    expect(normalizeT3(env({ event: 'run.end', result }), NOW)[0].kind).toBe(kind);
  });

  it('maps native subagents', () => {
    const [ev] = normalizeT3(env({ event: 'sub.start', sub: '2bea46ae84b0d876', subTitle: 'Fetch ACF' }), NOW);
    expect(ev).toMatchObject({ kind: 'subagent.start', agentId: '2bea46ae84b0d876', agentName: 'Fetch ACF', detail: 'Fetch ACF' });
  });

  it('rejects bad ids and unknown events', () => {
    expect(normalizeT3(env({ event: 'thread.open', thread: '../x' }), NOW)).toEqual([]);
    expect(normalizeT3(env({ event: 'sub.start', sub: 'a b' }), NOW)).toEqual([]);
    expect(normalizeT3(env({ event: 'rm' }), NOW)).toEqual([]);
  });
});

describe('t3 tracker', () => {
  it('opens threads, follows runs and requests, and closes settled threads', () => {
    const t = new T3Tracker();
    expect(events(t.update([thread()], NOW))).toEqual(['thread.open']);
    expect(events(t.update([thread({ run: 'running' })], NOW + 1))).toEqual(['run.start']);
    expect(events(t.update([thread({ run: 'running', pendingRequests: 1 })], NOW + 2))).toEqual(['request.open']);
    expect(events(t.update([thread({ run: 'running' })], NOW + 3))).toEqual(['request.close']);
    expect(events(t.update([thread({ run: 'failed' })], NOW + 4))).toEqual(['run.end failed']);
    expect(events(t.update([thread({ title: 'Renamed', run: 'failed' })], NOW + 5))).toEqual(['thread.meta']);
    expect(events(t.update([], NOW + 6))).toEqual(['thread.close']);
  });

  it('starts a thread already running and sends heartbeats', () => {
    const t = new T3Tracker();
    expect(events(t.update([thread({ run: 'running' })], NOW))).toEqual(['thread.open', 'run.start']);
    expect(events(t.update([thread({ run: 'running' })], NOW + 61_000))).toEqual(['heartbeat']);
  });

  it('follows native subagents', () => {
    const t = new T3Tracker();
    t.update([thread({ run: 'running' })], NOW);
    expect(events(t.update([thread({ run: 'running', subagents: [{ id: 'a1', title: 'x' }] })], NOW + 1))).toEqual(['sub.start a1']);
    expect(events(t.update([thread({ run: 'running' })], NOW + 2))).toEqual(['sub.stop a1']);
  });

  it('leaves state and subagents to the hooks while they are active', () => {
    const t = new T3Tracker();
    const hooks = () => true;
    expect(events(t.update([thread({ run: 'running', subagents: [{ id: 'a1' }] })], NOW, hooks))).toEqual(['thread.open']);
    expect(events(t.update([thread({ run: 'completed' })], NOW + 1, hooks))).toEqual([]);
    expect(events(t.update([thread({ run: 'completed' })], NOW + 2))).toEqual([]);
  });

  it('keeps idle threads alive before the engine removes them', () => {
    const t = new T3Tracker();
    t.update([thread()], NOW);
    expect(events(t.update([thread()], NOW + 2 * 60 * 60_000))).toEqual(['thread.meta']);
  });
});

describe('t3 rows', () => {
  it('builds threads from database rows', () => {
    const threads = toThreads(
      [{ id: TID, title: 'T', instance: 'claudeAgent_hs7_claude', project: 'p', model: 'm', native: SID, driver: 'claudeAgent', run: 'running', pending: 2 }],
      [{ thread: TID, id: 'subagent:x', child: 'thread:subagent:2bea46ae84b0d876', title: 'Sub' }],
      { claudeAgent_hs7_claude: 'HS7 Claude' },
    );
    expect(threads).toEqual([
      { id: TID, title: 'T', project: 'p', provider: 'HS7 Claude', model: 'm', nativeSessionId: SID, run: 'running', pendingRequests: 2, subagents: [{ id: '2bea46ae84b0d876', title: 'Sub' }] },
    ]);
    expect(toThreads([{ id: TID, title: 'T', driver: 'opencode', native: 'x', run: 'weird' }], [])[0]).toMatchObject({ nativeSessionId: undefined, run: undefined });
    expect(shortId('runtime-request:a%3Ab:c d')).toBe('c_d');
  });

  it('is on when the database exists and can be turned off', () => {
    const { dir, cleanup } = makeTempDir('t3-home-');
    expect(t3OptionsFromEnv({ AGENT_OFFICE_T3_HOME: dir })).toBeUndefined();
    fs.writeFileSync(path.join(dir, 'statev2.sqlite'), '');
    expect(t3OptionsFromEnv({ AGENT_OFFICE_T3_HOME: dir })?.dbPath).toBe(path.join(dir, 'statev2.sqlite'));
    expect(t3OptionsFromEnv({ AGENT_OFFICE_T3_HOME: dir, AGENT_OFFICE_T3: 'off' })).toBeUndefined();
    cleanup();
  });
});

describe('t3 in the office engine', () => {
  it('shows the thread title, working while a run is active', () => {
    const engine = new OfficeEngine({}, () => NOW);
    const t = new T3Tracker();
    const feed = (list: T3Envelope[]) => list.flatMap((e) => normalizeT3(e, NOW)).forEach((e) => engine.ingest(e));
    feed(t.update([thread()], NOW));
    expect(engine.getAgent(`t3:${TID}`)).toMatchObject({ name: 'HS7-762 Threads', role: 'HS7 Claude', state: 'available', projectName: 'hs7_jenkins' });
    feed(t.update([thread({ run: 'running', pendingRequests: 1 })], NOW + 1));
    expect(engine.getAgent(`t3:${TID}`)?.state).toBe('waiting');
    feed(t.update([thread({ run: 'completed' })], NOW + 2));
    expect(engine.getAgent(`t3:${TID}`)?.state).toBe('done');
  });
});

describe('t3 merged with claude code hooks', () => {
  const TOKEN = 'a'.repeat(48);
  let server: RunningServer | undefined;

  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  it('routes hook events of a T3 Claude thread to the thread character', async () => {
    server = await startServer({
      port: 0,
      token: TOKEN,
      staticDir: null,
      quiet: true,
      t3: { dbPath: 'unused', intervalMs: 60_000 },
      t3Read: async () => [thread({ nativeSessionId: SID })],
    });
    const post = (payload: Record<string, unknown>) =>
      rawRequest(server!.port, {
        method: 'POST',
        path: '/api/events/claude-code',
        headers: { 'content-type': 'application/json', [TOKEN_HEADER]: TOKEN },
        body: JSON.stringify({ v: 1, source: 'hook', ts: Date.now(), payload }),
      });

    for (let i = 0; i < 50 && !server.engine.getAgent(`t3:${TID}`); i++) await new Promise((r) => setTimeout(r, 20));
    expect(server.engine.getAgent(`t3:${TID}`)?.name).toBe('HS7-762 Threads');

    await post({ hook_event_name: 'PreToolUse', session_id: SID, tool_name: 'Bash', tool_use_id: 'toolu_1' });
    await post({ hook_event_name: 'SubagentStart', session_id: SID, agent_id: 'sub1', agent_type: 'Explore' });
    const main = server.engine.getAgent(`t3:${TID}`);
    expect(main).toMatchObject({ state: 'working', currentTool: 'Bash', name: 'HS7-762 Threads' });
    expect(server.engine.getAgent(`t3:${TID}:sub1`)?.kind).toBe('subagent');
    expect(server.engine.getAgent(`claude-code:${SID}`)).toBeUndefined();

    await post({ hook_event_name: 'SessionEnd', session_id: SID, reason: 'other' });
    expect(server.engine.getAgent(`t3:${TID}`)?.state).not.toBe('disconnected');

    await post({ hook_event_name: 'SessionStart', session_id: 'other-session', source: 'startup' });
    expect(server.engine.getAgent('claude-code:other-session')).toBeDefined();
  });
});
