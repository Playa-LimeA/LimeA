const riffTag = 0x52494646;
const waveTag = 0x57415645;
const formatTag = 0x666d7420;
const dataTag = 0x64617461;

// WAV uses RIFF chunk lengths, which exclude the header and any alignment byte.
export function hasCompleteWavAudio(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0) !== riffTag || view.getUint32(8) !== waveTag) return false;
  const end = view.getUint32(4, true) + 8;
  if (end > bytes.byteLength) return false;

  let blockAlign = 0;
  let audioBytes = 0;
  let offset = 12;
  while (offset + 8 <= end) {
    const tag = view.getUint32(offset);
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    offset = start + size + (size % 2);
    if (offset > end) return false;
    if (tag === formatTag) {
      if (
        size < 16 ||
        !view.getUint16(start, true) ||
        !view.getUint16(start + 2, true) ||
        !view.getUint32(start + 4, true)
      )
        return false;
      blockAlign = view.getUint16(start + 12, true);
    }
    if (tag === dataTag) audioBytes = size;
  }
  return offset === end && blockAlign > 0 && audioBytes >= blockAlign;
}
