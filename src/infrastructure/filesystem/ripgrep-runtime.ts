import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { FileSearchError } from '../../harness/ports/file-search.ts';

/** Resolve only the pinned, bundled engine. Never search PATH or download at runtime. */
export function createRipgrepResolver(resourcesDirectory?: string): () => Promise<string> {
  let loaded: Promise<string> | undefined;
  return () => {
    loaded ??= (async () => {
      try {
        if (!resourcesDirectory) return (await import('@vscode/ripgrep')).rgPath;
        const root = resourcesDirectory.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked');
        const name = process.platform === 'win32' ? 'rg.exe' : 'rg';
        const file = join(root, name);
        const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8')) as {
          version: string;
          platform: string;
          arch: string;
          sha256: string;
        };
        const hash = createHash('sha256')
          .update(await readFile(file))
          .digest('hex');
        if (
          manifest.version !== '1.18.0' ||
          manifest.platform !== process.platform ||
          manifest.arch !== process.arch ||
          hash !== manifest.sha256
        )
          throw new Error('search-resources');
        return file;
      } catch {
        loaded = undefined;
        throw new FileSearchError('search-engine-unavailable');
      }
    })();
    return loaded;
  };
}
