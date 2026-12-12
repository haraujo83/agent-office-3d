/**
 * Defensive validation of messages received from the local service.
 * The WebSocket is local, but the UI must never crash (or render garbage)
 * because of an unexpected or malformed message: unknown types are ignored,
 * invalid agents/entries are dropped and optional fields are normalised.
 */
import {
  AGENT_STATES,
  type ActivityEntry,
  type ActivityLevel,
  type AgentSnapshot,
  type OfficeSnapshot,
  type ProviderId,
  type ServerMessage,
} from '../../shared/protocol.ts';

type Obj = Record<string, unknown>;

const LEVELS: readonly ActivityLevel[] = ['info', 'success', 'warning', 'error'];
const PROVIDERS: readonly ProviderId[] = ['claude-code', 'jenkins', 't3', 'docker', 'codex', 'opencode', 'gemini-cli', 'openclaw', 'demo'];
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

export function sanitizeActivity(raw: unknown): ActivityEntry | null {
  if (!isObj(raw)) return null;
  const id = str(raw.id);
  const ts = num(raw.ts);
  const agentKey = str(raw.agentKey);
  const messageKey = str(raw.messageKey);
  const kind = str(raw.kind);
  if (!id || ts === undefined || !agentKey || !messageKey || !kind) return null;
  const level = LEVELS.includes(raw.level as ActivityLevel) ? (raw.level as ActivityLevel) : 'info';
  let params: Record<string, string | number> | undefined;
  if (isObj(raw.params)) {
    params = {};
    for (const [k, v] of Object.entries(raw.params)) {
      if (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))) params[k] = v;
    }
  }
  return {
    id,
    ts,
    agentKey,
    agentName: str(raw.agentName) ?? '?',
    sessionId: str(raw.sessionId) ?? '',
    projectName: str(raw.projectName),
    kind: kind as ActivityEntry['kind'],
    level,
    messageKey,
    params,
    simulated: raw.simulated === true ? true : undefined,
  };
}

export function sanitizeAgent(raw: unknown): AgentSnapshot | null {
  if (!isObj(raw)) return null;
  const key = str(raw.key);
  const sessionId = str(raw.sessionId);
  const state = raw.state as AgentSnapshot['state'];
  if (!key || !sessionId || !AGENT_STATES.includes(state)) return null;
  const kind: AgentSnapshot['kind'] = raw.kind === 'subagent' ? 'subagent' : 'main';
  const provider = PROVIDERS.includes(raw.provider as ProviderId) ? (raw.provider as ProviderId) : 'claude-code';
  const recent = Array.isArray(raw.recent)
    ? raw.recent.map(sanitizeActivity).filter((e): e is ActivityEntry => e !== null)
    : [];
  const lastError = isObj(raw.lastError) && num(raw.lastError.ts) !== undefined
    ? { ts: num(raw.lastError.ts) as number, tool: str(raw.lastError.tool), kind: str(raw.lastError.kind) }
    : undefined;
  const createdAt = num(raw.createdAt) ?? 0;
  return {
    key,
    provider,
    kind,
    sessionId,
    agentId: str(raw.agentId),
    parentKey: str(raw.parentKey),
    shortId: str(raw.shortId) ?? key.slice(-8),
    name: str(raw.name) ?? '?',
    role: str(raw.role),
    color: HEX_COLOR.test(str(raw.color) ?? '') ? (raw.color as string) : '#77DD77',
    deskIndex: Number.isInteger(raw.deskIndex) ? (raw.deskIndex as number) : -1,
    state,
    stateSince: num(raw.stateSince) ?? 0,
    stateReason: str(raw.stateReason),
    currentTool: str(raw.currentTool),
    currentTask: str(raw.currentTask),
    projectName: str(raw.projectName),
    projectPath: str(raw.projectPath),
    model: str(raw.model),
    createdAt,
    lastEventAt: num(raw.lastEventAt) ?? createdAt,
    toolCount: num(raw.toolCount) ?? 0,
    errorCount: num(raw.errorCount) ?? 0,
    toolErrorUntil: num(raw.toolErrorUntil),
    lastError,
    recent,
    simulated: raw.simulated === true,
  };
}

export function sanitizeSnapshot(raw: unknown): OfficeSnapshot | null {
  if (!isObj(raw) || !Array.isArray(raw.agents) || !Array.isArray(raw.activity)) return null;
  return {
    agents: raw.agents.map(sanitizeAgent).filter((a): a is AgentSnapshot => a !== null),
    activity: raw.activity.map(sanitizeActivity).filter((e): e is ActivityEntry => e !== null),
    serverTime: num(raw.serverTime) ?? Date.now(),
  };
}

/** Parse a raw WebSocket payload. Returns null for anything that is not a known, well-formed message. */
export function parseServerMessage(data: unknown): ServerMessage | null {
  let raw: unknown = data;
  if (typeof data === 'string') {
    try {
      raw = JSON.parse(data);
    } catch {
      return null;
    }
  }
  if (!isObj(raw)) return null;
  switch (raw.type) {
    case 'hello': {
      const snapshot = sanitizeSnapshot(raw.snapshot);
      if (!snapshot) return null;
      const providers = Array.isArray(raw.providers)
        ? raw.providers.filter((p): p is ProviderId => PROVIDERS.includes(p as ProviderId))
        : [];
      return {
        type: 'hello',
        protocol: num(raw.protocol) ?? 0,
        serverVersion: str(raw.serverVersion) ?? '',
        providers,
        snapshot,
      };
    }
    case 'agent.upsert': {
      const agent = sanitizeAgent(raw.agent);
      return agent ? { type: 'agent.upsert', agent } : null;
    }
    case 'agent.remove': {
      const key = str(raw.key);
      return key ? { type: 'agent.remove', key } : null;
    }
    case 'activity': {
      const entry = sanitizeActivity(raw.entry);
      return entry ? { type: 'activity', entry } : null;
    }
    case 'pong':
      return { type: 'pong', serverTime: num(raw.serverTime) ?? 0 };
    default:
      return null;
  }
}
