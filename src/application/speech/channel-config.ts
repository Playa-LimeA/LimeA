import { createHash } from 'node:crypto';
import type { PublicSpeechConfiguration } from '@limea/plugin-api';
import type { SpeechDescriptor } from '../../shared/contracts/speech-channels.ts';
export * from '../../shared/contracts/speech-configuration.ts';
export function speechServiceIdentity(
  d: SpeechDescriptor,
  options: PublicSpeechConfiguration['options'],
) {
  if (!d.scopeFields.length) return d.serviceIdentity;
  return (
    d.serviceIdentity +
    '#' +
    createHash('sha256')
      .update(JSON.stringify([...d.scopeFields].sort().map((k) => [k, options[k]])))
      .digest('hex')
  );
}
