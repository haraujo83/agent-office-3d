import type { ProviderAdapter } from '../types.ts';
import { normalizeDocker } from './normalize.ts';

export { normalizeDocker } from './normalize.ts';

/** Docker adapter: containers read by server/sources/docker.ts (or POSTed to /api/events/docker). */
export const dockerAdapter: ProviderAdapter = {
  id: 'docker',
  displayName: 'Docker',
  implemented: true,
  normalize: normalizeDocker,
};
