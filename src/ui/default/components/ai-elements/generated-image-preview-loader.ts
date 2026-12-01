export const MAX_GENERATED_IMAGE_PREVIEWS = 24;

interface PreviewRequest {
  readers: number;
  settled: boolean;
  result: Promise<string | null>;
}

/** 每条助手消息共享读取和转换结果，最后一个预览卸载后释放。 */
export function createGeneratedImagePreviewLoader(load: (executionId: string) => Promise<string>) {
  const requests = new Map<string, PreviewRequest>();
  let active = 0;

  const removeUnused = (executionId: string, request: PreviewRequest) => {
    if (request.readers === 0 && request.settled) requests.delete(executionId);
  };

  return (executionId: string) => {
    if (active >= MAX_GENERATED_IMAGE_PREVIEWS) return undefined;
    let request = requests.get(executionId);
    if (!request) {
      if (requests.size >= MAX_GENERATED_IMAGE_PREVIEWS) return undefined;
      const pending: PreviewRequest = {
        readers: 0,
        settled: false,
        result: Promise.resolve()
          .then(() => load(executionId))
          .catch(() => null)
          .finally(() => {
            pending.settled = true;
            removeUnused(executionId, pending);
          }),
      };
      requests.set(executionId, pending);
      request = pending;
    }

    request.readers++;
    active++;
    const retained = request;
    let released = false;
    return {
      result: retained.result,
      release() {
        if (released) return;
        released = true;
        active--;
        retained.readers--;
        removeUnused(executionId, retained);
      },
    };
  };
}

export type GeneratedImagePreviewLoader = ReturnType<typeof createGeneratedImagePreviewLoader>;
