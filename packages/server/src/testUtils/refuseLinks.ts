import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';

/** Makes this process' `link()` fail with `code`, as on a disk without hard links. `only`: for paths that contain it. Returns the undo. */
export function refuseLinks(code: string, only = ''): () => void {
  const original = fs.promises.link;
  fs.promises.link = async (from, to) => {
    if (!String(to).includes(only)) return original(from, to);
    throw Object.assign(new Error(`${code}: link '${String(from)}' -> '${String(to)}'`), {code, syscall: 'link', path: String(from)});
  };
  syncBuiltinESMExports();
  return () => {
    fs.promises.link = original;
    syncBuiltinESMExports();
  };
}
