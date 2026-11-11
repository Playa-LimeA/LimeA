import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, Redo2, Trash2, Undo2, X } from 'lucide-react';
import type {
  AnnotationDocument,
  AnnotationInsertReason,
  ImageAnnotationInsertPlan,
  ImageAnnotationsApi,
} from '../../../../shared/contracts/image-annotation';
import type { MessageImageInput, PreviewImage } from '../../../../shared/contracts/local-images';
import { annotationInsertText, annotationListText } from '../../../../shared/annotation-list';
import { Button } from '../../components/ui/button';
import { mountAnnotator, type AnnotatorHandle } from './annotator';
import { createAnnotationSaver } from './annotation-saver';
import './annotation-panel.css';

type Status = 'idle' | 'saving' | 'saved' | 'error' | 'copied' | 'copyFailed';

/** 只插清单的原因直接决定界面文案，避免把错误码原样抛给用户。 */
const REASON_KEYS = {
  'workspace-mismatch': 'annotation.reason.workspaceMismatch',
  'no-relative-path': 'annotation.reason.noRelativePath',
  'version-changed': 'annotation.reason.versionChanged',
  'source-too-large': 'annotation.reason.sourceTooLarge',
  'read-image-unavailable': 'annotation.reason.readImageUnavailable',
  'preview-missing': 'annotation.reason.previewMissing',
} as const satisfies Record<AnnotationInsertReason, string>;

export function AnnotationPanel({
  api,
  target,
  image,
  language,
  onClose,
  onInsertText,
  draftSessionId,
}: {
  api: ImageAnnotationsApi;
  target: Pick<MessageImageInput, 'sessionId' | 'messageId' | 'source'>;
  image: PreviewImage;
  language: 'zh-CN' | 'en-US';
  onClose: () => void;
  /** 返回 false 表示草稿已切走（会话已变），调用方应提示未插入。 */
  onInsertText?: ((text: string, sessionId: string) => boolean) | undefined;
  /** 草稿所属会话；子代理消息的图片会话与主会话不同，不能拿图片会话去比较。 */
  draftSessionId?: string | null | undefined;
}) {
  const { t } = useTranslation('shell');
  const surface = useRef<HTMLDivElement>(null);
  const editor = useRef<AnnotatorHandle | null>(null);
  const latest = useRef<AnnotationDocument | null>(null);
  const [document_, setDocument] = useState<AnnotationDocument | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [loadError, setLoadError] = useState(false);
  const [reloadToken, setReloadToken] = useState(0);
  const [inserting, setInserting] = useState(false);
  const [inserted, setInserted] = useState<{
    plan: ImageAnnotationInsertPlan;
    count: number;
  } | null>(null);
  const [insertError, setInsertError] = useState<'failed' | 'session-changed' | 'changed' | null>(
    null,
  );
  // 插入要等保存与核对；期间继续编辑会让清单落后于存储，插入前用它判断。
  const revision = useRef(0);
  // 面板关闭后旧实例的请求仍会返回；失效标记保证它不会再写草稿。
  const alive = useRef(true);

  const key = `${target.sessionId}\u0000${target.messageId}\u0000${target.source}`;
  const identity = useMemo(
    () => ({ sessionId: target.sessionId, messageId: target.messageId, source: target.source }),
    [target.sessionId, target.messageId, target.source],
  );
  const saver = useMemo(
    () =>
      createAnnotationSaver({
        save: (value) => api.saveImageAnnotation({ ...identity, document: value }),
        onStatus: setStatus,
      }),
    [api, identity],
  );

  useEffect(() => {
    let cancelled = false;
    setDocument(null);
    setLoadedKey(null);
    setLoadError(false);
    setStatus('idle');
    void api
      .getImageAnnotation(identity)
      .then((record) => {
        if (cancelled) return;
        const next: AnnotationDocument = record?.document ?? {
          version: 1,
          target: { messageId: identity.messageId, source: identity.source },
          nextIndex: 1,
          image: { width: image.width, height: image.height },
          items: [],
        };
        latest.current = next;
        setDocument(next);
        setLoadedKey(key);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [api, identity, key, image.width, image.height, reloadToken]);

  useEffect(() => {
    if (!loadedKey || loadedKey !== key || !surface.current || !latest.current) return;
    const handle = mountAnnotator(surface.current, {
      image: { url: image.dataUrl, width: image.width, height: image.height },
      document: latest.current,
      onChange(value) {
        latest.current = value;
        revision.current += 1;
        setDocument(value);
        // 内容变了，上一次「已插入」的说明不再准确。
        setInserted(null);
        setInsertError(null);
        saver.set(value);
      },
      onSelectionChange: setSelected,
    });
    editor.current = handle;
    return () => {
      handle.destroy();
      editor.current = null;
    };
  }, [loadedKey, image.dataUrl, image.width, image.height, key, saver]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => () => saver.dispose(), [saver]);

  const updateNote = (id: string, note: string) => {
    const value = latest.current;
    if (!value) return;
    const next = {
      ...value,
      items: value.items.map((item) => (item.id === id ? { ...item, note } : item)),
    };
    latest.current = next;
    revision.current += 1;
    setDocument(next);
    setInserted(null);
    setInsertError(null);
    editor.current?.setNote(id, note);
    saver.set(next);
  };

  const insertDraft = useCallback(async () => {
    const value = latest.current;
    if (!value?.items.length || !onInsertText || inserting) return;
    // 连点两次会插两段：按钮在 flush 期间也必须保持禁用。
    setInserting(true);
    setInserted(null);
    setInsertError(null);
    const at = revision.current;
    try {
      // 插入前必须落库：清单与存储不一致时，模型拿到的说明会和重新打开的标注不符。
      const saved = await saver.flush();
      // 关闭面板后旧请求直接作废：新实例里的编辑不会更新旧实例的版本号。
      if (!alive.current) return;
      if (!saved) {
        setStatus('error');
        return;
      }
      const plan = await api.planImageAnnotationInsert(identity);
      if (!alive.current) return;
      // 等待期间改过标注：不能把旧内容写进草稿却显示成功。
      if (revision.current !== at) {
        setInsertError('changed');
        return;
      }
      // 等待期间用户可能切了会话：由宿主按当前草稿判断，避免把 A 会话的清单写进 B。
      if (
        !draftSessionId ||
        !onInsertText(annotationInsertText(value, language, plan), draftSessionId)
      ) {
        setInsertError('session-changed');
        return;
      }
      setInserted({ plan, count: value.items.length });
    } catch {
      if (alive.current) setInsertError('failed');
    } finally {
      if (alive.current) setInserting(false);
    }
  }, [api, draftSessionId, identity, inserting, language, onInsertText, saver]);

  const close = useCallback(async () => {
    const ok = await saver.flush();
    if (!ok) {
      setStatus('error');
      return;
    }
    onClose();
  }, [saver, onClose]);

  const ordered = document_
    ? [...document_.items].sort((left, right) => left.index - right.index)
    : [];

  return (
    <section className="annotation-panel" aria-label={t('annotation.title')}>
      <header className="annotation-panel-header">
        <span>{t('annotation.title')}</span>
        <span className="annotation-panel-status" role="status">
          {status === 'saving'
            ? t('annotation.saving')
            : status === 'saved'
              ? t('annotation.saved')
              : status === 'error'
                ? t('annotation.saveFailed')
                : status === 'copied'
                  ? t('annotation.copied')
                  : status === 'copyFailed'
                    ? t('annotation.copyFailed')
                    : ''}
        </span>
        <div className="annotation-panel-actions">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('annotation.undo')}
            title={t('annotation.undo')}
            onClick={() => editor.current?.undo()}
          >
            <Undo2 size={15} />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('annotation.redo')}
            title={t('annotation.redo')}
            onClick={() => editor.current?.redo()}
          >
            <Redo2 size={15} />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('annotation.removeSelected')}
            title={t('annotation.removeSelected')}
            disabled={!selected}
            onClick={() => editor.current?.removeSelected()}
          >
            <Trash2 size={15} />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('annotation.close')}
            title={t('annotation.close')}
            onClick={() => void close()}
          >
            <X size={15} />
          </Button>
        </div>
      </header>
      {loadError ? (
        <div className="annotation-panel-error" role="alert">
          <p>{t('annotation.loadFailed')}</p>
          <Button variant="outline" size="sm" onClick={() => setReloadToken((value) => value + 1)}>
            {t('annotation.retry')}
          </Button>
        </div>
      ) : (
        <>
          <p className="annotation-panel-hint">{t('annotation.hint')}</p>
          <div className="annotation-surface" ref={surface} />
          {status === 'error' && (
            <div className="annotation-panel-error" role="alert">
              <p>{t('annotation.saveFailed')}</p>
              <div className="annotation-panel-error-actions">
                <Button variant="outline" size="sm" onClick={() => void saver.flush()}>
                  {t('annotation.retry')}
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    saver.discard();
                    onClose();
                  }}
                >
                  {t('annotation.discardAndClose')}
                </Button>
              </div>
            </div>
          )}
          {document_ && (
            <div className="annotation-list">
              <div className="annotation-list-header">
                <span>{t('annotation.count', { count: ordered.length })}</span>
                <div className="annotation-list-actions">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!ordered.length}
                    onClick={() => {
                      void navigator.clipboard
                        .writeText(annotationListText(document_, language))
                        .then(() => setStatus('copied'))
                        .catch(() => setStatus('copyFailed'));
                    }}
                  >
                    <Copy size={13} aria-hidden="true" />
                    {t('annotation.copyList')}
                  </Button>
                  {onInsertText ? (
                    <Button
                      size="sm"
                      disabled={!ordered.length || inserting}
                      onClick={() => void insertDraft()}
                    >
                      {t(inserting ? 'annotation.inserting' : 'annotation.insertDraft')}
                    </Button>
                  ) : null}
                </div>
              </div>
              {inserted ? (
                <p className="annotation-panel-insert" aria-live="polite">
                  {'relativePath' in inserted.plan
                    ? t('annotation.insertedPath', { count: inserted.count })
                    : t('annotation.insertedList', {
                        reason: t(REASON_KEYS[inserted.plan.reason]),
                      })}
                </p>
              ) : null}
              {insertError ? (
                <p className="annotation-panel-insert" role="alert">
                  {t(
                    insertError === 'session-changed'
                      ? 'annotation.insertSessionChanged'
                      : insertError === 'changed'
                        ? 'annotation.insertChanged'
                        : 'annotation.insertFailed',
                  )}
                </p>
              ) : null}
              {ordered.length ? (
                ordered.map((item) => (
                  <div className="annotation-item" key={item.id}>
                    <span className="annotation-item-index">#{item.index}</span>
                    <input
                      className="annotation-item-note"
                      value={item.note ?? ''}
                      maxLength={200}
                      placeholder={t('annotation.notePlaceholder')}
                      aria-label={t('annotation.noteLabel', { index: item.index })}
                      onChange={(event) => updateNote(item.id, event.target.value)}
                      onFocus={() => editor.current?.select(item.id)}
                    />
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('annotation.remove', { index: item.index })}
                      title={t('annotation.remove', { index: item.index })}
                      onClick={() => editor.current?.remove(item.id)}
                    >
                      <Trash2 size={14} />
                    </Button>
                  </div>
                ))
              ) : (
                <p className="annotation-panel-empty">{t('annotation.empty')}</p>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
