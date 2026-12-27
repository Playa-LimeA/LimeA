import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ChevronDown,
  CornerDownRight,
  ListOrdered,
  Pencil,
  Play,
  Trash2,
  Undo2,
} from 'lucide-react';
import type {
  SessionInput,
  SessionInputQueue,
  SessionInputResult,
} from '../../../../shared/contracts/session-inputs';
import type { useSessionInputs } from './use-session-inputs';
import { pluginPromptDisplayText } from '../../../../shared/plugin-prompt';
import { AttachmentList } from './composer-attachments';
import './input-queue.css';

type Act = ReturnType<typeof useSessionInputs>['act'];
type Outcome = SessionInputResult['outcome'] | undefined;
type VisibleState = 'queued' | 'editing' | 'steering' | 'frozen';

/** 紧贴输入框上方的待发队列；条目操作都以版本条件提交，以后台回执为准。 */
export function InputQueue({
  queue,
  runId,
  act,
  failed,
}: {
  queue: SessionInputQueue | null;
  runId: string | null;
  act: Act;
  failed: boolean;
}) {
  const { t } = useTranslation('shell');
  const [notice, setNotice] = useState<string | null>(null);
  const [collapsedSession, setCollapsedSession] = useState<string | null>(null);
  const listId = useId();
  if (!queue || (!queue.items.length && !queue.paused)) return null;
  const first = queue.items[0];
  const expanded = collapsedSession !== queue.sessionId;
  const report = (outcome: Outcome) =>
    setNotice(outcome && outcome !== 'ok' ? t(`chat.queue.outcome.${outcome}`) : null);
  return (
    <div className="cy-input-queue" aria-label={t('chat.queue.label')}>
      {first && (
        <button
          type="button"
          className="cy-input-queue__toggle"
          aria-expanded={expanded}
          aria-controls={listId}
          onClick={() => setCollapsedSession(expanded ? queue.sessionId : null)}
        >
          <ListOrdered aria-hidden="true" className="size-icon-sm" />
          <span>
            {t('chat.queue.label')} · {queue.items.length}
          </span>
          {!expanded && (
            <span className="cy-input-queue__preview" aria-hidden="true">
              {pluginPromptDisplayText(first.content) || first.attachments?.[0]?.name}
            </span>
          )}
          <ChevronDown aria-hidden="true" className="size-icon-sm" />
        </button>
      )}
      {queue.paused && queue.items.length > 0 && (
        <div className="cy-input-queue__paused" role="status">
          <span>{t(`chat.queue.paused.${queue.pauseReason ?? 'stopped'}`)}</span>
          <button
            type="button"
            className="cy-input-queue__resume"
            onClick={() => void act({ action: 'resume' }).then((r) => report(r?.outcome))}
          >
            <ScrapbookIcon
              name="play"
              fallback={Play}
              aria-hidden="true"
              className="size-icon-sm"
            />
            {t('chat.queue.resume')}
          </button>
        </div>
      )}
      <ul id={listId} className="cy-input-queue__list" hidden={!expanded}>
        {queue.items.map((item) => (
          <QueueItem key={item.inputId} item={item} runId={runId} act={act} onOutcome={report} />
        ))}
      </ul>
      {(notice || failed) && (
        <p className="cy-input-queue__notice" role="status">
          {notice ?? t('chat.queue.failed')}
        </p>
      )}
    </div>
  );
}

function QueueItem({
  item,
  runId,
  act,
  onOutcome,
}: {
  item: SessionInput;
  runId: string | null;
  act: Act;
  onOutcome: (outcome: Outcome) => void;
}) {
  const { t } = useTranslation('shell');
  const [draft, setDraft] = useState(item.content);
  const [busy, setBusy] = useState(false);
  const run = async (action: Parameters<Act>[0]) => {
    setBusy(true);
    try {
      onOutcome((await act(action))?.outcome);
    } finally {
      setBusy(false);
    }
  };
  const base = { inputId: item.inputId, version: item.version };
  if (item.state === 'editing')
    return (
      <li className="cy-input-queue__item is-editing">
        <textarea
          aria-label={t('chat.queue.editLabel')}
          className="cy-input-queue__editor"
          value={draft}
          rows={Math.min(6, Math.max(2, draft.split('\n').length))}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Escape') void run({ action: 'cancel-edit', ...base });
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && draft.trim())
              void run({ action: 'save', ...base, content: draft });
          }}
        />
        <div className="cy-input-queue__actions">
          <button
            type="button"
            disabled={busy}
            onClick={() => void run({ action: 'cancel-edit', ...base })}
          >
            {t('chat.queue.cancelEdit')}
          </button>
          <button
            type="button"
            className="is-primary"
            disabled={busy || !draft.trim()}
            onClick={() => void run({ action: 'save', ...base, content: draft })}
          >
            {t('chat.queue.save')}
          </button>
        </div>
      </li>
    );
  const frozen = item.state === 'frozen';
  const canSteer = item.state === 'queued' && item.steerable && Boolean(runId);
  return (
    <li className="cy-input-queue__item" data-state={item.state}>
      <span className="cy-input-queue__state">
        {t(`chat.queue.state.${item.state as VisibleState}`)}
      </span>
      <span className="cy-input-queue__summary" title={pluginPromptDisplayText(item.content)}>
        {pluginPromptDisplayText(item.content).replace(/\s+/g, ' ')}
        {item.attachments?.length ? (
          <AttachmentList
            attachments={item.attachments}
            scopeFor={(attachment) => ({
              scope: 'queue',
              sessionId: item.sessionId,
              inputId: item.inputId,
              attachmentId: attachment.attachmentId,
            })}
            {...(frozen
              ? {}
              : {
                  onRemove: (attachment: { attachmentId: string }) =>
                    void run({
                      action: 'remove-attachment',
                      ...base,
                      attachmentId: attachment.attachmentId,
                    }),
                })}
          />
        ) : null}
      </span>
      <div className="cy-input-queue__actions">
        {canSteer && (
          <button
            type="button"
            disabled={busy}
            title={t('chat.queue.steerHint')}
            onClick={() => void run({ action: 'steer', ...base, runId: runId! })}
          >
            <CornerDownRight aria-hidden="true" className="size-icon-sm" />
            {t('chat.queue.steer')}
          </button>
        )}
        {item.state === 'queued' && !item.steerable && runId && (
          <span className="cy-input-queue__hint">{t('chat.queue.notSteerable')}</span>
        )}
        {item.state === 'steering' && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void run({ action: 'unsteer', ...base })}
          >
            <Undo2 aria-hidden="true" className="size-icon-sm" />
            {t('chat.queue.unsteer')}
          </button>
        )}
        {!frozen && (
          <button
            type="button"
            disabled={busy}
            aria-label={t('chat.queue.edit')}
            title={t('chat.queue.edit')}
            onClick={() => {
              setDraft(item.content);
              void run({ action: 'edit', ...base });
            }}
          >
            <ScrapbookIcon
              name="edit-file"
              fallback={Pencil}
              aria-hidden="true"
              className="size-icon-sm"
            />
          </button>
        )}
        {!frozen && (
          <button
            type="button"
            disabled={busy}
            aria-label={t(
              item.attachments?.length ? 'chat.queue.deleteWithAttachments' : 'chat.queue.delete',
            )}
            title={t(
              item.attachments?.length ? 'chat.queue.deleteWithAttachments' : 'chat.queue.delete',
            )}
            onClick={() => void run({ action: 'delete', ...base })}
          >
            <Trash2 aria-hidden="true" className="size-icon-sm" />
          </button>
        )}
      </div>
    </li>
  );
}
