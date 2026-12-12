import type { ProviderAdapter } from '../types.ts';
import { normalizeJenkins } from './normalize.ts';

export { buildAgentId, buildDetail, normalizeJenkins } from './normalize.ts';

/** Jenkins adapter: builds read by server/sources/jenkins.ts (or POSTed to /api/events/jenkins). */
export const jenkinsAdapter: ProviderAdapter = {
  id: 'jenkins',
  displayName: 'Jenkins',
  implemented: true,
  normalize: normalizeJenkins,
};
