import { getCache, waitUntil } from '@vercel/functions';
import type { ParkingStore } from './parking-alternatives';

// One regional dataset for all public destinations, independent of the person
// requesting directions. Local development uses the process-local store.
export function parkingStore(): ParkingStore | undefined {
  if (typeof process === 'undefined' || process.env.VERCEL_ENV !== 'production') return undefined;
  const key = 'wave:parking:gyeongnam:accessible:v1';
  return {
    read: async () => getCache().get(key),
    save: async (value, ttl) => getCache().set(key, value, { ttl }),
    finish: work => waitUntil(work),
  };
}
