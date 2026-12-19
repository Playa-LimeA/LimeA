import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import {
  fileErrorCodeSchema,
  type ExternalFileApplication,
  type FileErrorCode,
  type FilesApi,
} from '../../../../../shared/contracts/files.ts';

/** 右栏可能已收起，或正在预览另一份文件。仅在用户选择外部应用后借用一个独立视图。 */
export async function openFileReferenceExternally(
  files: Pick<FilesApi['files'], 'request'>,
  target: {
    sessionId: string;
    workspaceId: string;
    relativePath: string;
    application: ExternalFileApplication;
  },
  signal: AbortSignal,
) {
  const { sessionId, workspaceId, relativePath, application } = target;
  const { backendEpoch, viewId, generation, initialSnapshotId, initialSequence } =
    await files.request({
      type: 'openView',
      sessionId,
      workspaceId,
      generation: 1,
      requestId: crypto.randomUUID(),
    });
  const context = { backendEpoch, viewId, generation };
  let released = false;
  function release() {
    if (released) return;
    released = true;
    void files
      .request({ ...context, type: 'disposeView', requestId: crypto.randomUUID() })
      .catch(() => {});
  }
  signal.addEventListener('abort', release, { once: true });
  try {
    if (signal.aborted) return;
    await files.request({
      ...context,
      type: 'ackSnapshot',
      initialSnapshotId,
      initialSequence,
      requestId: crypto.randomUUID(),
    });
    if (signal.aborted) return;
    await files.request({
      ...context,
      type: 'openExternally',
      relativePath,
      application,
      requestId: crypto.randomUUID(),
    });
  } finally {
    signal.removeEventListener('abort', release);
    release();
  }
}

export function useExternalFileReference(
  files: FilesApi['files'],
  active: boolean,
  sessionId: string | null,
  workspaceId: string | null | undefined,
) {
  const pending = useRef<AbortController | null>(null);
  const [error, setError] = useState<FileErrorCode | null>(null);
  useLayoutEffect(() => {
    setError(null);
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [active, files, sessionId, workspaceId]);

  const open = useCallback(
    async (relativePath: string, application: ExternalFileApplication) => {
      if (!active || !sessionId || !workspaceId || pending.current) return;
      const request = new AbortController();
      pending.current = request;
      setError(null);
      try {
        await openFileReferenceExternally(
          files,
          { sessionId, workspaceId, relativePath, application },
          request.signal,
        );
      } catch (cause) {
        if (request.signal.aborted) return;
        const code = fileErrorCodeSchema.safeParse(
          cause && typeof cause === 'object' && 'code' in cause ? cause.code : undefined,
        );
        setError(code.success ? code.data : 'external-open-failed');
      } finally {
        if (pending.current === request) pending.current = null;
      }
    },
    [active, files, sessionId, workspaceId],
  );
  return { open, error, dismiss: () => setError(null) };
}
