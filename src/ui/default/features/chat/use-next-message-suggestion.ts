import { useCallback, useEffect, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';

export interface NextMessageSuggestionTarget {
  sessionId: string;
  runId: string;
}

export interface ComposerSuggestion {
  text: string | null;
  dismiss(): void;
  hide(): void;
  accept(): string | null;
}

export function useNextMessageSuggestion({
  services,
  target,
  blocked,
  ready,
  isNativeWindowVisible,
  markEditorActivity,
}: {
  services: Pick<DesktopApi, 'nextMessageSuggestion' | 'onChatEvent' | 'onWindowStateChanged'>;
  target: NextMessageSuggestionTarget | null;
  blocked: boolean;
  ready: boolean;
  isNativeWindowVisible(): boolean;
  markEditorActivity(): void;
}): ComposerSuggestion {
  const consumed = useRef<NextMessageSuggestionTarget | null>(null);
  const requestRef = useRef<string | null>(null);
  const [preview, setPreview] = useState<{
    target: NextMessageSuggestionTarget;
    requestId: string;
    text: string;
  } | null>(null);
  const cancel = useCallback(
    (requestId: string) => {
      if (requestRef.current !== requestId) return;
      requestRef.current = null;
      void services.nextMessageSuggestion({ type: 'cancel', requestId }).catch(() => {});
    },
    [services],
  );
  const hide = useCallback(() => {
    if (target) consumed.current = target;
    if (requestRef.current) cancel(requestRef.current);
    setPreview(null);
  }, [target, cancel]);
  const dismiss = () => {
    markEditorActivity();
    hide();
  };

  useEffect(() => {
    if (!target || consumed.current === target) return;
    if (blocked || !isNativeWindowVisible() || document.hidden || !document.hasFocus()) {
      consumed.current = target;
      return;
    }
    // A fast completion may precede the send acknowledgement and the first queue snapshot.
    if (!ready) return;
    consumed.current = target;
    const requestId = crypto.randomUUID();
    requestRef.current = requestId;
    const invalidate = () => {
      if (requestRef.current === requestId) hide();
    };
    const visibilityChanged = () => {
      if (document.hidden) invalidate();
    };
    const unsubscribeChat = services.onChatEvent((event) => {
      if (
        event.type === 'next-message-suggestion-invalidated' &&
        event.sessionId === target.sessionId &&
        event.requestId === requestId
      )
        invalidate();
    });
    const unsubscribeWindow = services.onWindowStateChanged((state) => {
      if (state.isVisible === false) invalidate();
    });
    window.addEventListener('blur', invalidate);
    document.addEventListener('visibilitychange', visibilityChanged);

    void services
      .nextMessageSuggestion({ type: 'start', ...target, requestId })
      .then((text) => {
        if (
          text &&
          requestRef.current === requestId &&
          isNativeWindowVisible() &&
          !document.hidden &&
          document.hasFocus()
        )
          setPreview({ target, requestId, text });
      })
      .catch(() => {});

    return () => {
      unsubscribeChat();
      unsubscribeWindow();
      window.removeEventListener('blur', invalidate);
      document.removeEventListener('visibilitychange', visibilityChanged);
      cancel(requestId);
    };
  }, [services, target, blocked, ready, cancel, hide, isNativeWindowVisible]);

  const text =
    ready && !blocked && preview?.target === target && preview.requestId === requestRef.current
      ? preview.text
      : null;
  const accept = () => {
    if (
      !text ||
      preview?.requestId !== requestRef.current ||
      !isNativeWindowVisible() ||
      document.hidden ||
      !document.hasFocus()
    )
      return null;
    dismiss();
    return text;
  };
  return { text, dismiss, hide, accept };
}
