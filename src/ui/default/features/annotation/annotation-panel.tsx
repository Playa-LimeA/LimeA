import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, Copy, Redo2, Trash2, Undo2 } from 'lucide-react';
import type {
  AnnotationDocument,
  AnnotationInsertReason,
  ImageAnnotationInsertPlan,
  ImageAnnotationsApi,
} from '../../../../shared/contracts/image-annotation';
import type { MessageImageInput, PreviewImage } from '../../../../shared/contracts/local-images';
import { annotationInsertText, annotationListText } from '../../../../shared/annotation-list';
import { Button } from '../../components/ui/button';
import type { AnnotatorHandle } from './annotator';
import { AnnotationCanvas } from './annotation-canvas';
import { ImageViewer, type ImageViewerHandle } from '../../components/image-viewer';
import { createAnnotationSaver } from './annotation-saver';
import './annotation-panel.css';

type Status = 'idle' | 'saving' | 'saved' | 'error';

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
  name,
  actions,
  onModeChange,
  onInsertText,
  draftSessionId,
}: {
  api: ImageAnnotationsApi;
  target: Pick<MessageImageInput, 'sessionId' | 'messageId' | 'source'>;
  image: PreviewImage;
  language: 'zh-CN' | 'en-US';
  name: string;
  actions?: ReactNode;
  onModeChange?: (annotating: boolean) => void;
  /** 返回 false 表示草稿已切走（会话已变），调用方应提示未插入。 */
  onInsertText?: ((text: string, sessionId: string) => boolean) | undefined;
  /** 草稿所属会话；子代理消息的图片会话与主会话不同，不能拿图片会话去比较。 */
  draftSessionId?: string | null | undefined;
}) {
  const { t } = useTranslation('shell');
  const viewer = useRef<ImageViewerHandle>(null);
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);
  const [annotating, setAnnotating] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [closing, setClosing] = useState(false);
  const closingRef = useRef(false);
  const generation = useRef(0);
  const editor = useRef<AnnotatorHandle | null>(null);
  const latest = useRef<AnnotationDocument | null>(null);
  const [document_, setDocument] = useState<AnnotationDocument | null>(null);
  const [initialDocument, setInitialDocument] = useState<AnnotationDocument | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [status, setStatus] = useState<Status>('idle');
  const [copyStatus, setCopyStatus] = useState<'copied' | 'copyFailed' | null>(null);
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
  const saveScope = useMemo(() => ({ identity, epoch: reloadToken }), [identity, reloadToken]);
  const saver = useMemo(
    () =>
      createAnnotationSaver({
        save: (value) => api.saveImageAnnotation({ ...saveScope.identity, document: value }),
        onStatus: setStatus,
      }),
    [api, saveScope],
  );

  useEffect(() => {
    let cancelled = false;
    setDocument(null);
    setInitialDocument(null);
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
        setInitialDocument(next);
        setLoadedKey(key);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [api, identity, key, image.width, image.height, reloadToken]);

  const changeDocument = useCallback(
    (value: AnnotationDocument) => {
      if (closingRef.current) return;
      latest.current = value;
      revision.current += 1;
      setDocument(value);
      setInserted(null);
      setInsertError(null);
      setCopyStatus(null);
      saver.set(value);
    },
    [saver],
  );
  const select = useCallback((id: string | null) => {
    setSelected(id);
    if (id) setExpanded(true);
  }, []);
  useEffect(() => {
    if (!expanded || !selected) return;
    const body = list.current;
    const item = body?.querySelector<HTMLElement>('[data-selected="true"]');
    if (!body || !item) return;
    const bodyBox = body.getBoundingClientRect(),
      itemBox = item.getBoundingClientRect();
    if (itemBox.top < bodyBox.top) body.scrollTop += itemBox.top - bodyBox.top;
    else if (itemBox.bottom > bodyBox.bottom) body.scrollTop += itemBox.bottom - bodyBox.bottom;
  }, [selected, expanded]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current += 1;
    };
  }, [key]);

  useEffect(() => () => saver.dispose(), [saver]);

  const updateNote = (id: string, note: string) => {
    if (closingRef.current) return;
    editor.current?.setNote(id, note);
  };

  const insertDraft = useCallback(async () => {
    const value = latest.current;
    if (!value?.items.length || !onInsertText || inserting || closingRef.current) return;
    // 连点两次会插两段：按钮在 flush 期间也必须保持禁用。
    setInserting(true);
    setInserted(null);
    setInsertError(null);
    const at = revision.current;
    const token = generation.current;
    try {
      // 插入前必须落库：清单与存储不一致时，模型拿到的说明会和重新打开的标注不符。
      const saved = await saver.flush();
      // 关闭面板后旧请求直接作废：新实例里的编辑不会更新旧实例的版本号。
      if (!alive.current || generation.current !== token) return;
      if (!saved) {
        setStatus('error');
        return;
      }
      const plan = await api.planImageAnnotationInsert(identity);
      if (!alive.current || generation.current !== token) return;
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
      if (alive.current && generation.current === token) setInsertError('failed');
    } finally {
      if (alive.current && generation.current === token) setInserting(false);
    }
  }, [api, draftSessionId, identity, inserting, language, onInsertText, saver]);

  const close = async (discard = false) => {
    if (closingRef.current) return;
    closingRef.current = true;
    setClosing(true);
    const token = ++generation.current;
    setInserting(false);
    editor.current?.setEnabled(false);
    if (discard) saver.discard();
    const ok = await saver.flush();
    if (!alive.current || token !== generation.current) return;
    if (ok || discard) {
      if (discard) {
        // 等旧队列结束，再清理失败留下的 dirty；旧实例卸载不能重放丢弃内容。
        saver.discard();
        setInitialDocument(null);
        setReloadToken((value) => value + 1);
      }
      viewer.current?.freezeView();
      setAnnotating(false);
      onModeChange?.(false);
    } else {
      setStatus('error');
      editor.current?.setEnabled(true);
    }
    closingRef.current = false;
    setClosing(false);
  };

  const ordered = document_
    ? [...document_.items].sort((left, right) => left.index - right.index)
    : [];

  const ready = loadedKey === key && Boolean(initialDocument);
  const disabled = closing || !ready;
  return (
    <section className="annotation-panel" aria-label={t('annotation.title')}>
      <ImageViewer
        image={image}
        name={name}
        handleRef={viewer}
        annotating={annotating}
        actions={
          <>
            <div className="image-mode-toggle" role="group" aria-label={t('files.image.mode')}>
              <Button
                variant="ghost"
                size="sm"
                aria-pressed={!annotating}
                disabled={closing}
                onClick={() => {
                  if (annotating) void close();
                }}
              >
                {t('files.image.view')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                aria-pressed={annotating}
                disabled={closing}
                onClick={() => {
                  if (annotating) return;
                  viewer.current?.freezeView();
                  setAnnotating(true);
                  onModeChange?.(true);
                }}
              >
                {t('annotation.annotate')}
                {ordered.length > 0 && (
                  <span className="annotation-mode-count">{ordered.length}</span>
                )}
              </Button>
            </div>
            {actions}
          </>
        }
        renderOverlay={(frame, panning) =>
          ready && initialDocument ? (
            <AnnotationCanvas
              key={`${key}:${reloadToken}`}
              initialDocument={initialDocument}
              frame={frame}
              visible={annotating}
              enabled={annotating && !closing && !panning}
              editorRef={editor}
              onChange={changeDocument}
              onSelectionChange={select}
            />
          ) : null
        }
        drawerVisible={annotating}
        drawerExpanded={expanded}
        drawer={
          <div className="annotation-drawer">
            <div className="annotation-list-header">
              <Button
                variant="ghost"
                size="sm"
                className="annotation-collapse"
                aria-expanded={expanded}
                aria-controls={listId}
                onClick={() => {
                  viewer.current?.freezeView();
                  setExpanded((value) => !value);
                }}
              >
                {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                {t('annotation.annotate')}
                <span className="annotation-mode-count">{ordered.length}</span>
              </Button>
              <span className="annotation-panel-status" role="status">
                {t(
                  closing || status === 'saving'
                    ? 'annotation.saving'
                    : status === 'saved'
                      ? 'annotation.saved'
                      : status === 'error'
                        ? 'annotation.saveFailed'
                        : 'files.image.originalUnchanged',
                )}
              </span>
              {onInsertText && (
                <Button
                  size="sm"
                  disabled={disabled || !ordered.length || inserting}
                  onClick={() => void insertDraft()}
                >
                  {t(inserting ? 'annotation.inserting' : 'annotation.insertDraft')}
                </Button>
              )}
            </div>
            <div id={listId} ref={list} className="annotation-drawer-body" hidden={!expanded}>
              {loadError ? (
                <div className="annotation-panel-error" role="alert">
                  <p>{t('annotation.loadFailed')}</p>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={closing}
                    onClick={() => setReloadToken((value) => value + 1)}
                  >
                    {t('annotation.retry')}
                  </Button>
                </div>
              ) : !ready ? (
                <p className="annotation-panel-empty" role="status">
                  {t('annotation.loading')}
                </p>
              ) : (
                <>
                  <div className="annotation-panel-actions">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('annotation.undo')}
                      title={t('annotation.undo')}
                      disabled={disabled}
                      onClick={() => editor.current?.undo()}
                    >
                      <Undo2 size={15} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('annotation.redo')}
                      title={t('annotation.redo')}
                      disabled={disabled}
                      onClick={() => editor.current?.redo()}
                    >
                      <Redo2 size={15} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('annotation.removeSelected')}
                      title={t('annotation.removeSelected')}
                      disabled={disabled || !selected}
                      onClick={() => editor.current?.removeSelected()}
                    >
                      <Trash2 size={15} />
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="annotation-copy"
                      disabled={disabled || !ordered.length}
                      onClick={() => {
                        if (!document_) return;
                        void navigator.clipboard
                          .writeText(annotationListText(document_, language))
                          .then(() => setCopyStatus('copied'))
                          .catch(() => setCopyStatus('copyFailed'));
                      }}
                    >
                      <ScrapbookIcon name="copy-message" fallback={Copy} size={13} />
                      {t('annotation.copyList')}
                    </Button>
                  </div>
                  {status === 'error' && (
                    <div className="annotation-panel-error" role="alert">
                      <p>{t('annotation.saveFailed')}</p>
                      <div className="annotation-panel-error-actions">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={closing}
                          onClick={() => void saver.flush()}
                        >
                          {t('annotation.retry')}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={closing}
                          onClick={() => void close(true)}
                        >
                          {t('annotation.discardAndClose')}
                        </Button>
                      </div>
                    </div>
                  )}
                  {copyStatus && (
                    <p className="annotation-panel-insert" role="status">
                      {t(`annotation.${copyStatus}`)}
                    </p>
                  )}
                  {inserted && (
                    <p className="annotation-panel-insert" role="status">
                      {'relativePath' in inserted.plan
                        ? t('annotation.insertedPath', { count: inserted.count })
                        : t('annotation.insertedList', {
                            reason: t(REASON_KEYS[inserted.plan.reason]),
                          })}
                    </p>
                  )}
                  {insertError && (
                    <p className="annotation-panel-insert" role="alert">
                      {t(
                        insertError === 'session-changed'
                          ? 'annotation.insertSessionChanged'
                          : insertError === 'changed'
                            ? 'annotation.insertChanged'
                            : 'annotation.insertFailed',
                      )}
                    </p>
                  )}
                  <div className="annotation-list">
                    {ordered.length ? (
                      ordered.map((item) => (
                        <div
                          className="annotation-item"
                          key={item.id}
                          data-selected={selected === item.id}
                        >
                          <div className="annotation-item-header">
                            <button
                              type="button"
                              className="annotation-item-select"
                              disabled={disabled}
                              aria-expanded={selected === item.id}
                              aria-label={t('annotation.select', { index: item.index })}
                              onClick={() => editor.current?.select(item.id)}
                            >
                              <span className="annotation-item-index">{item.index}</span>
                              <span className="annotation-item-summary">
                                {item.note || t('annotation.notePlaceholder')}
                              </span>
                              <ChevronRight size={13} />
                            </button>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              disabled={disabled}
                              aria-label={t('annotation.remove', { index: item.index })}
                              title={t('annotation.remove', { index: item.index })}
                              onClick={() => editor.current?.remove(item.id)}
                            >
                              <Trash2 size={14} />
                            </Button>
                          </div>
                          {selected === item.id && (
                            <textarea
                              className="annotation-item-note"
                              value={item.note ?? ''}
                              maxLength={200}
                              rows={2}
                              disabled={disabled}
                              placeholder={t('annotation.notePlaceholder')}
                              aria-label={t('annotation.noteLabel', { index: item.index })}
                              onChange={(event) => updateNote(item.id, event.target.value)}
                            />
                          )}
                        </div>
                      ))
                    ) : (
                      <p className="annotation-panel-empty">{t('annotation.empty')}</p>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        }
      />
    </section>
  );
}
