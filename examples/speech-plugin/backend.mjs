// A deterministic local fixture: no network, API keys, model downloads or speech service.
function tone(options) {
  const rate = 22050;
  const count = Math.floor(rate * Number(options.duration));
  const bytes = new Uint8Array(44 + count * 2);
  const view = new DataView(bytes.buffer);
  const word = (offset, value) =>
    [...value].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  word(0, 'RIFF');
  view.setUint32(4, bytes.length - 8, true);
  word(8, 'WAVE');
  word(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  word(36, 'data');
  view.setUint32(40, count * 2, true);
  for (let n = 0; n < count; n++)
    view.setInt16(
      44 + n * 2,
      Math.sin((n * 2 * Math.PI * Number(options.frequency)) / rate) * 1600,
      true,
    );
  return bytes;
}
const checkConfig = () => ({ status: 'ready' });
const scan = async (_input, context) => {
  await new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(context.signal.reason);
    };
    const timer = setTimeout(() => {
      context.signal.removeEventListener('abort', abort);
      resolve();
    }, 100);
    context.signal.addEventListener('abort', abort, { once: true });
    if (context.signal.aborted) abort();
  });
  context.reportProgress({ fraction: 1, message: 'Local scan complete' });
  return [{ value: 'sine', label: 'Local sine tone' }];
};
export function apply(context) {
  for (const name of ['form', 'panel'])
    context.speech.register({
      id: 'example.speech.' + name,
      checkConfig,
      validateConfig: checkConfig,
      async synthesize(_input, operation) {
        operation.signal.throwIfAborted();
        return { audio: tone(operation.configuration.options), format: 'wav' };
      },
      listModels: (operation) => scan(null, operation),
      ...(name === 'panel'
        ? {
            actions: {
              scanModels: {
                validateInput: (v) => v === null,
                validateOutput: Array.isArray,
                run: scan,
              },
            },
          }
        : {}),
    });
}
