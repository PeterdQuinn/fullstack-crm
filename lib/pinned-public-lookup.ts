import type { LookupAddress, LookupOptions } from 'node:dns';

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | LookupAddress[], family?: number) => void;

/** Pin HTTPS requests to an address that was already checked for public scope. */
export function pinnedPublicLookup(address: string, family = 4) {
  return (_hostname: string, options: LookupOptions, callback: LookupCallback) => {
    if ('all' in options && options.all) {
      callback(null, [{ address, family }]);
      return;
    }
    callback(null, address, family);
  };
}
