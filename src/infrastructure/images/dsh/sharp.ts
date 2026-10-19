import { createRequire } from 'node:module';
import type sharp from 'sharp';
let instance: typeof sharp | undefined;
/** Load the native entry only when reading images, in ESM tests and the bundled CJS backend. */
export function requireSharp(): typeof sharp {
  const load = createRequire(typeof __filename === 'string' ? __filename : import.meta.url);
  return (instance ??= load('sharp') as typeof sharp);
}
