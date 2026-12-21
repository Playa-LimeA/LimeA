import { createRequire } from 'node:module';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function loadNative(name: 'file-diff' | 'workspace-search' | 'world-search'): unknown {
  // Source, tsc's out/{storage,execution}/native and Electron's out/main[/chunks].
  // Never resolve a native library from the user's workspace or current directory.
  const url = import.meta.url;
  const dir = dirname(fileURLToPath(url)).replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
  const out = url.endsWith('.ts')
    ? resolve(dir, '../../out')
    : resolve(dir, basename(dir) === 'main' ? '..' : '../..');
  return createRequire(url)(resolve(out, 'native/limea-' + name + '.node'));
}
