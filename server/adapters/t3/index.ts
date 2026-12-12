import type { ProviderAdapter } from '../types.ts';
import { normalizeT3 } from './normalize.ts';

export { normalizeT3 } from './normalize.ts';

/** T3 Code adapter: threads read by server/sources/t3.ts (or POSTed to /api/events/t3). */
export const t3Adapter: ProviderAdapter = {
  id: 't3',
  displayName: 'T3 Code',
  implemented: true,
  normalize: normalizeT3,
};
