import { createContext, useContext, useEffect, useState } from 'react';
import { ImageIcon, LoaderCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type {
  LocalImagesApi,
  MessageImage,
  MessageImageInput,
} from '../../../../shared/contracts/local-images';
import type { GeneratedImagePreviewLoader } from './generated-image-preview-loader';
import '../image-viewer.css';

export const LocalImageHostContext = createContext<{
  generated?: import('../../../../shared/contracts/image-generation').ImageGenerationApi['getGeneratedImage'];
  retryGeneratedImageOutput?: import('../../../../shared/contracts/image-generation').ImageGenerationApi['retryGeneratedImageOutput'];
  generatedMessageReferences?: { active: boolean };
  get: LocalImagesApi['getMessageImage'];
  open: (input: MessageImageInput, snapshot: MessageImage) => void;
} | null>(null);
export const LocalImageMessageContext = createContext<{
  sessionId: string;
  messageId: string;
  streaming: boolean;
  locateGeneratedImage?: (executionId: string) => void;
  loadGeneratedImage?: GeneratedImagePreviewLoader;
} | null>(null);

export function LocalImage({
  source,
  alt,
  compact = false,
}: {
  source: string;
  alt: string;
  compact?: boolean;
}) {
  const { t } = useTranslation('shell');
  const host = useContext(LocalImageHostContext);
  const message = useContext(LocalImageMessageContext);
  const get = host?.get;
  const [value, setValue] = useState<MessageImage | null>(null);
  const sessionId = message?.sessionId,
    messageId = message?.messageId,
    streaming = message?.streaming;
  useEffect(() => {
    setValue(null);
    if (!get || !sessionId || !messageId) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempts = 0;
    const load = async () => {
      try {
        const result = await get({ sessionId, messageId, source });
        if (active) setValue(result);
      } catch {
        if (!active) return;
        if (streaming && attempts++ < 30)
          timer = setTimeout(() => {
            void load();
          }, 400);
        else setValue({ state: 'unavailable', source, capturedAt: 0 });
      }
    };
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [get, sessionId, messageId, source, streaming]);
  if (!host || !message) return <span>{alt}</span>;
  const status = !value
    ? 'files.image.loading'
    : value.state === 'ready'
      ? 'files.image.open'
      : 'files.image.unavailable';
  const label = `${alt || source.split(/[\\/]/).at(-1)} · ${t(status)}`;
  const Placeholder = value ? ImageIcon : LoaderCircle;
  return (
    <button
      type="button"
      className="chat-local-image"
      aria-label={compact ? label : undefined}
      disabled={value?.state !== 'ready'}
      onClick={() =>
        value &&
        host.open({ sessionId: message.sessionId, messageId: message.messageId, source }, value)
      }
      title={compact ? label : source}
    >
      {value?.image && (
        <img
          src={value.image.dataUrl}
          width={value.image.width}
          height={value.image.height}
          alt={alt}
        />
      )}
      {compact && !value?.image && (
        <Placeholder
          aria-hidden="true"
          className={value ? undefined : 'motion-safe:animate-spin'}
        />
      )}
      {!compact && <span className="chat-local-image-label">{label}</span>}
    </button>
  );
}
