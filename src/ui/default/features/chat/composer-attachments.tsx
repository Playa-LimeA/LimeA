import { createContext, useContext, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, FileText, Image as ImageIcon, Loader2, X } from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type {
  AttachmentPreview,
  AttachmentPreviewInput,
  MessageAttachment,
} from '../../../../shared/contracts/attachments';
import { Dialog, DialogContent, DialogTitle } from '../../components/ui/dialog';
import type { ComposerAttachments } from './use-composer-attachments';
import './composer-attachments.css';

/** 附件预览只经主进程读取应用快照；不接受任何路径。 */
export const AttachmentServicesContext = createContext<Pick<
  DesktopApi,
  'attachmentPreview'
> | null>(null);

const size = (bytes: number) =>
  bytes < 1024
    ? `${bytes} B`
    : bytes < 1024 * 1024
      ? `${(bytes / 1024).toFixed(1)} KiB`
      : `${(bytes / 1024 / 1024).toFixed(1)} MiB`;

function usePreview(input: AttachmentPreviewInput | null) {
  const services = useContext(AttachmentServicesContext);
  const [state, setState] = useState<{ preview?: AttachmentPreview; url?: string; failed?: true }>(
    {},
  );
  const key = input ? JSON.stringify(input) : null;
  useEffect(() => {
    if (!key || !services) return;
    let alive = true;
    // 页面的内容安全策略只允许 data: 图片，不放宽到 blob:。
    const dataUrl = (data: Uint8Array, mediaType: string) =>
      new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error ?? new Error('attachment-preview-failed'));
        reader.readAsDataURL(new Blob([data as Uint8Array<ArrayBuffer>], { type: mediaType }));
      });
    services
      .attachmentPreview(JSON.parse(key) as AttachmentPreviewInput)
      .then(async (preview) => {
        const url =
          preview.kind === 'image' ? await dataUrl(preview.data, preview.mediaType) : undefined;
        if (alive) setState({ preview, ...(url ? { url } : {}) });
      })
      .catch(() => alive && setState({ failed: true }));
    return () => {
      alive = false;
    };
  }, [key, services]);
  return state;
}

function Thumbnail({
  attachment,
  scope,
}: {
  attachment: MessageAttachment;
  scope: AttachmentPreviewInput | null;
}) {
  const { url } = usePreview(attachment.kind === 'image' ? scope : null);
  if (attachment.kind === 'image' && url)
    return <img className="composer-attachment__thumb" src={url} alt="" draggable={false} />;
  return attachment.kind === 'image' ? (
    <ImageIcon aria-hidden="true" className="size-icon-md" />
  ) : (
    <FileText aria-hidden="true" className="size-icon-md" />
  );
}

export function AttachmentPreviewDialog({
  attachment,
  scope,
  onClose,
}: {
  attachment: MessageAttachment;
  scope: AttachmentPreviewInput;
  onClose(): void;
}) {
  const { t } = useTranslation('shell');
  const { preview, url, failed } = usePreview(scope);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="attachment-preview-dialog">
        <DialogTitle className="attachment-preview-dialog__title">{attachment.name}</DialogTitle>
        {failed ? (
          <p role="status">{t('chat.attachments.previewFailed')}</p>
        ) : !preview ? (
          <Loader2 aria-hidden="true" className="size-icon-md animate-spin" />
        ) : preview.kind === 'image' ? (
          <img className="attachment-preview-dialog__image" src={url} alt={attachment.name} />
        ) : (
          <pre className="attachment-preview-dialog__text">{preview.text}</pre>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** 输入框上方的附件条：上传中、已就绪、失败三种状态，可逐个移除。 */
export function ComposerAttachmentStrip({
  attachments,
  imageUnsupported,
}: {
  attachments: ComposerAttachments;
  imageUnsupported: boolean;
}) {
  const { t } = useTranslation('shell');
  const [open, setOpen] = useState<MessageAttachment | null>(null);
  const draftId = attachments.submission?.attachmentDraftId;
  if (!attachments.items.length) return null;
  return (
    <div className="composer-attachments" aria-label={t('chat.attachments.label')}>
      <ul className="composer-attachments__list">
        {attachments.items.map((item) => (
          <li
            key={item.attachmentId}
            className="composer-attachment"
            data-status={item.status}
            title={item.error ? t(`chat.attachments.error.${errorKey(item.error)}`) : item.name}
          >
            <button
              type="button"
              className="composer-attachment__main"
              disabled={item.status !== 'ready' || !item.view}
              onClick={() => item.view && setOpen(item.view)}
            >
              {item.status === 'uploading' ? (
                <Loader2 aria-hidden="true" className="size-icon-md animate-spin" />
              ) : item.status === 'error' || !item.view ? (
                <AlertCircle aria-hidden="true" className="size-icon-md" />
              ) : (
                <Thumbnail
                  attachment={item.view}
                  scope={
                    draftId ? { scope: 'draft', draftId, attachmentId: item.attachmentId } : null
                  }
                />
              )}
              <span className="composer-attachment__name">
                {item.name || t('chat.attachments.unnamed')}
              </span>
              <span className="composer-attachment__meta">
                {item.status === 'error'
                  ? t(`chat.attachments.error.${errorKey(item.error)}`)
                  : item.view
                    ? size(item.view.bytes)
                    : t('chat.attachments.uploading')}
              </span>
            </button>
            <button
              type="button"
              className="composer-attachment__remove"
              aria-label={t('chat.attachments.remove', { name: item.name })}
              title={t('chat.attachments.remove', { name: item.name })}
              onClick={() => void attachments.remove(item.attachmentId)}
            >
              <X aria-hidden="true" className="size-icon-sm" />
            </button>
          </li>
        ))}
      </ul>
      {imageUnsupported && attachments.hasImages && (
        <p className="composer-attachments__notice" role="status">
          {t('chat.attachments.imageUnsupported')}
        </p>
      )}
      {open && draftId && (
        <AttachmentPreviewDialog
          attachment={open}
          scope={{ scope: 'draft', draftId, attachmentId: open.attachmentId }}
          onClose={() => setOpen(null)}
        />
      )}
    </div>
  );
}

/** 已发送消息或待发项上的附件；点击后预览应用保存的快照。 */
export function AttachmentList({
  attachments,
  scopeFor,
  onRemove,
}: {
  attachments: readonly MessageAttachment[];
  scopeFor(attachment: MessageAttachment): AttachmentPreviewInput;
  onRemove?: ((attachment: MessageAttachment) => void) | undefined;
}) {
  const { t } = useTranslation('shell');
  const [open, setOpen] = useState<MessageAttachment | null>(null);
  return (
    <>
      <ul className="message-attachments">
        {attachments.map((attachment) => (
          <li
            key={attachment.attachmentId}
            className="composer-attachment"
            data-status="ready"
            data-omitted={attachment.omitted ? 'true' : undefined}
            title={attachment.omitted ? t('chat.attachments.omitted') : attachment.name}
          >
            <button
              type="button"
              className="composer-attachment__main"
              onClick={() => setOpen(attachment)}
            >
              <Thumbnail attachment={attachment} scope={scopeFor(attachment)} />
              <span className="composer-attachment__name">{attachment.name}</span>
              <span className="composer-attachment__meta">
                {attachment.omitted ? t('chat.attachments.omittedShort') : size(attachment.bytes)}
              </span>
            </button>
            {onRemove && (
              <button
                type="button"
                className="composer-attachment__remove"
                aria-label={t('chat.attachments.remove', { name: attachment.name })}
                title={t('chat.attachments.remove', { name: attachment.name })}
                onClick={() => onRemove(attachment)}
              >
                <X aria-hidden="true" className="size-icon-sm" />
              </button>
            )}
          </li>
        ))}
      </ul>
      {open && (
        <AttachmentPreviewDialog
          attachment={open}
          scope={scopeFor(open)}
          onClose={() => setOpen(null)}
        />
      )}
    </>
  );
}

const KNOWN_ERRORS = [
  'attachment-count-exceeded',
  'attachment-text-exceeded',
  'attachment-type-unsupported',
  'attachment-empty',
  'attachment-busy',
  'attachment-draft-unavailable',
  'image-size-exceeded',
  'image-type-unsupported',
  'image-dimensions-exceeded',
  'attachment-size-exceeded',
  'attachment-not-regular-file',
] as const;
type ErrorKey = (typeof KNOWN_ERRORS)[number] | 'attachment-failed';
function errorKey(code: string | undefined): ErrorKey {
  return KNOWN_ERRORS.find((known) => known === code) ?? 'attachment-failed';
}
