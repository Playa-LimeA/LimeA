import { constants, type Stats } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { fileTypeFromBuffer } from 'file-type';
import type { SpeechReferenceAudio } from '../../application/ports/speech-store.ts';
import { MIMO_MAX_REFERENCE_BYTES } from '../../shared/contracts/mimo-speech.ts';
import { speechError } from '../../shared/contracts/speech-error.ts';
import { hasCompleteWavAudio } from '../../shared/wav-audio.ts';

function sameAudioFile(expected: Stats, actual: Stats) {
  return (
    actual.isFile() &&
    expected.dev === actual.dev &&
    expected.ino === actual.ino &&
    expected.size === actual.size &&
    expected.mtimeMs === actual.mtimeMs &&
    expected.ctimeMs === actual.ctimeMs
  );
}

export async function readMimoReferenceAudio(
  path: string,
  signal: AbortSignal,
): Promise<Pick<SpeechReferenceAudio, 'format' | 'audio'>> {
  try {
    signal.throwIfAborted();
    const selected = await lstat(path);
    if (!selected.isFile() || selected.size <= 0 || selected.size > MIMO_MAX_REFERENCE_BYTES)
      throw speechError('speech-reference-invalid');
    const handle = await open(
      path,
      constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0),
    );
    try {
      if (!sameAudioFile(selected, await handle.stat()))
        throw speechError('speech-reference-invalid');
      const audio = Buffer.alloc(selected.size);
      let offset = 0;
      while (offset < audio.length) {
        signal.throwIfAborted();
        const { bytesRead } = await handle.read(
          audio,
          offset,
          Math.min(64 * 1024, audio.length - offset),
          offset,
        );
        if (!bytesRead) throw speechError('speech-reference-invalid');
        offset += bytesRead;
      }
      if (
        !sameAudioFile(selected, await handle.stat()) ||
        !sameAudioFile(selected, await lstat(path))
      )
        throw speechError('speech-reference-invalid');
      const format = (await fileTypeFromBuffer(audio))?.ext;
      if (format !== 'mp3' && (format !== 'wav' || !hasCompleteWavAudio(audio)))
        throw speechError('speech-reference-invalid');
      signal.throwIfAborted();
      return { audio, format };
    } finally {
      await handle.close();
    }
  } catch {
    signal.throwIfAborted();
    throw speechError('speech-reference-invalid');
  }
}
