import type { Model } from '../explore';
// Ten independent boolean guards; bit 9 is the upload-only files-field guard.
export const formGuards = [
  'page', 'form', 'enabled', 'key', 'read', 'database', 'sameHost', 'unmanaged', 'underLimit', 'files'
] as const;
export const formAllows = (mask: number, { upload }: {
  upload: boolean;
}) => (mask & (upload ? 1023 : 511)) === (upload ? 1023 : 511);
export function formModel({ omitGuard = -1 }: {
  omitGuard?: number;
} = {}): Model<number> {
  return {
    name: 'form-capability: ten boolean guards, submit/upload',
    init: () => Array.from({ length: 1024 }, (_, i) => i), key: String, next: () => [], terminal: () => true,
    invariants: {
      A13: (mask) => [false, true].every((upload) => !formAllows(omitGuard < 0 ? mask : mask | (1 << omitGuard), { upload }) || formAllows(mask, { upload }))
    },
  };
}
