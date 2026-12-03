import { createHash } from 'node:crypto';

/** Hash the exact x64 PE image, normalizing only the fields and table updated by signing. */
export function windowsPeIdentity(image: Buffer): string {
  const invalid = () => new Error('invalid x64 PE image');
  if (image.length < 64 || image.readUInt16LE(0) !== 0x5a4d) throw invalid();
  const pe = image.readUInt32LE(60);
  const optional = pe + 24;
  const checksum = optional + 64;
  const certificate = optional + 112 + 8 * 4;
  if (
    pe < 64 ||
    certificate + 8 > image.length ||
    image.readUInt32LE(pe) !== 0x4550 ||
    image.readUInt16LE(pe + 4) !== 0x8664 ||
    image.readUInt16LE(pe + 20) < certificate + 8 - optional ||
    image.readUInt16LE(optional) !== 0x20b ||
    image.readUInt32LE(optional + 108) < 5
  )
    throw invalid();
  const offset = image.readUInt32LE(certificate);
  const size = image.readUInt32LE(certificate + 4);
  if (
    (offset !== 0 || size !== 0) &&
    (offset < certificate + 8 || offset % 8 !== 0 || size < 8 || offset + size !== image.length)
  )
    throw invalid();
  return createHash('sha256')
    .update(image.subarray(0, checksum))
    .update(image.subarray(checksum + 4, certificate))
    .update(image.subarray(certificate + 8, offset || image.length))
    .digest('hex');
}
