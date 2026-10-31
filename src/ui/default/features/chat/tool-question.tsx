import { Suspense, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  MessageCircleQuestion,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type {
  AskAnswer,
  AskQuestionView,
  ToolQuestion,
} from '../../../../shared/contracts/tools/ask';
import { Item } from '../../components/ui/item';
import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/textarea';
import { AssistantMarkdown } from './assistant-markdown';

type Draft = {
  selected: string[];
  /** 「其他」的自填答案；text 题直接作为回答。 */
  custom: string;
  /** 对所选选项或自填答案的补充说明。 */
  note: string;
  other: boolean;
  skipped: boolean;
};
const empty = (): Draft => ({ selected: [], custom: '', note: '', other: false, skipped: false });
const complete = (draft: Draft, type: AskQuestionView['type']) => {
  if (draft.skipped) return true;
  if (type === 'text') return draft.custom.trim().length > 0;
  return draft.other ? draft.custom.trim().length > 0 : draft.selected.length > 0;
};

function QuestionCard({
  item,
  services,
  onAnswered,
  onStop,
  onCollapse,
}: {
  item: ToolQuestion;
  services: DesktopApi;
  onAnswered(id: string): void;
  onStop(): void;
  onCollapse(): void;
}) {
  const { t } = useTranslation('shell');
  const [index, setIndex] = useState(0);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    bodyRef.current
      ?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        'input:not(:disabled), textarea:not(:disabled)',
      )
      ?.focus();
  }, [index]);
  const [drafts, setDrafts] = useState<Map<string, Draft>>(() => new Map());
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  // 卡片按 questionId 挂载；后续轮询不重置本地单调时钟的截止点。
  const [localDeadline] = useState(() =>
    item.remainingMs === null ? null : performance.now() + item.remainingMs,
  );
  const [remaining, setRemaining] = useState<number | null>(item.remainingMs);
  useEffect(() => {
    if (localDeadline === null) return;
    const update = () => setRemaining(Math.max(0, localDeadline - performance.now()));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [localDeadline]);
  const question = item.questions[index]!;
  const draft = drafts.get(question.id) ?? empty();
  const allComplete = item.questions.every((q) => complete(drafts.get(q.id) ?? empty(), q.type));
  useEffect(() => {
    // 选中「其他」后直接聚焦自填答案，少一次点击。
    if (draft.other)
      bodyRef.current?.querySelector<HTMLTextAreaElement>(`#ask-other-${item.questionId}`)?.focus();
  }, [draft.other, index, item.questionId]);
  const change = (value: Draft) => {
    setFailed(false);
    setDrafts((previous) => new Map(previous).set(question.id, value));
  };
  const submit = async () => {
    if (pending) return;
    if (!allComplete) {
      setIndex(item.questions.findIndex((q) => !complete(drafts.get(q.id) ?? empty(), q.type)));
      return;
    }
    const answers: AskAnswer[] = item.questions.map((q) => {
      const value = drafts.get(q.id)!;
      const answer: AskAnswer = {
        id: q.id,
        selected: q.type === 'text' ? [] : value.selected,
      };
      if (value.custom.trim() && (q.type === 'text' || value.other)) answer.custom = value.custom;
      if (value.note.trim()) answer.note = value.note;
      return answer;
    });
    setPending(true);
    setFailed(false);
    try {
      await services.answerQuestion({ questionId: item.questionId, answers });
      onAnswered(item.questionId);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };
  const advance = () => {
    if (index === item.questions.length - 1) {
      void submit();
      return;
    }
    if (complete(draft, question.type)) setIndex((value) => value + 1);
  };
  const onTextKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (
      event.nativeEvent.isComposing ||
      event.keyCode === 229 ||
      event.repeat ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      advance();
    }
    if (event.key === 'Escape' && index > 0) {
      event.preventDefault();
      event.stopPropagation();
      setIndex((value) => value - 1);
    }
  };
  return (
    <Item
      variant="outline"
      size="sm"
      className="tool-approval-card ask-card"
      data-question-id={item.questionId}
    >
      <div className="ask-heading">
        <h3>
          <MessageCircleQuestion aria-hidden="true" className="size-icon-sm" />
          {t('ask.title')}
        </h3>
        {remaining !== null && (
          <span className="ask-countdown" aria-label={t('ask.timeRemaining')}>
            {t('ask.seconds', { count: Math.ceil(remaining / 1000) })}
          </span>
        )}
        <div className="ask-heading-actions">
          {item.questions.length > 1 && (
            <div className="ask-pager">
              <Button
                size="icon"
                variant="ghost"
                disabled={pending || index === 0}
                aria-label={t('ask.previous')}
                onClick={() => setIndex((value) => value - 1)}
              >
                <ChevronLeft className="size-icon-sm" />
              </Button>
              <span>
                {index + 1} / {item.questions.length}
              </span>
              <Button
                size="icon"
                variant="ghost"
                disabled={pending || index === item.questions.length - 1}
                aria-label={t('ask.next')}
                onClick={() => setIndex((value) => value + 1)}
              >
                <ChevronRight className="size-icon-sm" />
              </Button>
            </div>
          )}
          <Button
            size="icon"
            variant="ghost"
            className="ask-collapse"
            aria-label={t('ask.collapse')}
            onClick={onCollapse}
          >
            <ChevronDown className="size-icon-sm" />
          </Button>
        </div>
      </div>
      <div className="ask-body" ref={bodyRef} aria-busy={pending}>
        {question.header && <p className="ask-header">{question.header}</p>}
        <div className="ask-question">
          <Suspense fallback={<p>{question.question}</p>}>
            <AssistantMarkdown content={question.question} streaming={false} />
          </Suspense>
        </div>
        {question.options.length > 0 && (
          <fieldset className="ask-options" disabled={pending}>
            <legend className="sr-only">{question.question}</legend>
            {question.options.map((option, optionIndex) => (
              <label
                key={option.label}
                className="ask-option"
                data-selected={draft.selected.includes(option.label)}
              >
                <input
                  type={question.type === 'multi' ? 'checkbox' : 'radio'}
                  name={`${item.questionId}-${question.id}`}
                  checked={draft.selected.includes(option.label)}
                  onChange={() => {
                    const selected =
                      question.type === 'multi'
                        ? draft.selected.includes(option.label)
                          ? draft.selected.filter((value) => value !== option.label)
                          : [...draft.selected, option.label]
                        : [option.label];
                    change({
                      ...draft,
                      selected,
                      // 单选里「其他」与普通选项同级互斥，切回选项时丢弃自填答案。
                      ...(question.type === 'single' ? { other: false, custom: '' } : {}),
                      skipped: false,
                    });
                  }}
                />
                <span className="ask-option-number" aria-hidden="true">
                  {optionIndex + 1}
                </span>
                <span className="ask-option-copy">
                  <span className="ask-option-title">
                    {option.label}
                    {option.recommended && (
                      <span className="ask-recommended">{t('ask.recommended')}</span>
                    )}
                  </span>
                  {option.description && (
                    <span className="ask-option-description">{option.description}</span>
                  )}
                </span>
              </label>
            ))}
            {/* 界面补的「其他」与模型选项同级；选中后展开自填答案。 */}
            <label className="ask-option" data-selected={draft.other}>
              <input
                type={question.type === 'multi' ? 'checkbox' : 'radio'}
                name={`${item.questionId}-${question.id}`}
                checked={draft.other}
                onChange={() => {
                  if (question.type === 'single')
                    change({ ...draft, selected: [], other: true, skipped: false });
                  else
                    change({
                      ...draft,
                      other: !draft.other,
                      // 取消勾选时清掉自填内容，避免提交界面上已隐藏的答案。
                      custom: draft.other ? '' : draft.custom,
                      skipped: false,
                    });
                }}
              />
              <span className="ask-option-number" aria-hidden="true">
                {question.options.length + 1}
              </span>
              <span className="ask-option-copy">
                <span className="ask-option-title">{t('ask.other')}</span>
              </span>
            </label>
          </fieldset>
        )}
        {question.type === 'text' && (
          <>
            <label className="ask-custom-label" htmlFor={`ask-custom-${item.questionId}`}>
              {t('ask.textAnswer')}
            </label>
            <Textarea
              id={`ask-custom-${item.questionId}`}
              value={draft.custom}
              maxLength={2000}
              rows={2}
              disabled={pending}
              onChange={(event) => change({ ...draft, custom: event.target.value, skipped: false })}
              onKeyDown={onTextKeyDown}
            />
          </>
        )}
        {question.type !== 'text' && draft.other && (
          <>
            <label className="ask-custom-label" htmlFor={`ask-other-${item.questionId}`}>
              {t('ask.textAnswer')}
            </label>
            <Textarea
              id={`ask-other-${item.questionId}`}
              value={draft.custom}
              maxLength={2000}
              rows={2}
              disabled={pending}
              onChange={(event) => change({ ...draft, custom: event.target.value, skipped: false })}
              onKeyDown={onTextKeyDown}
            />
          </>
        )}
        {question.type !== 'text' && (
          <>
            <label className="ask-custom-label" htmlFor={`ask-custom-${item.questionId}`}>
              {t('ask.custom')}
            </label>
            <Textarea
              id={`ask-custom-${item.questionId}`}
              value={draft.note}
              maxLength={2000}
              rows={2}
              disabled={pending}
              onChange={(event) => change({ ...draft, note: event.target.value, skipped: false })}
              onKeyDown={onTextKeyDown}
            />
          </>
        )}
        {(draft.selected.length > 0 ||
          draft.custom.length > 0 ||
          draft.note.length > 0 ||
          draft.other ||
          draft.skipped) && (
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => change(empty())}>
            {t('ask.clear')}
          </Button>
        )}
        {failed && (
          <p role="alert" className="ask-error">
            {t('ask.submitFailed')}
          </p>
        )}
      </div>
      <div className="ask-actions">
        <div className="ask-progress" aria-label={t('ask.progress')}>
          {item.questions.map((q, i) => (
            <button
              key={q.id}
              type="button"
              disabled={pending}
              aria-label={t('ask.questionNumber', { count: i + 1 })}
              aria-current={i === index ? 'step' : undefined}
              onClick={() => setIndex(i)}
            >
              {complete(drafts.get(q.id) ?? empty(), q.type) ? '✓' : '○'} {i + 1}
            </button>
          ))}
        </div>
        <Button size="sm" variant="ghost" disabled={pending} onClick={onStop}>
          {t('ask.stop')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => {
            change({ ...empty(), skipped: true });
            if (index < item.questions.length - 1) setIndex((value) => value + 1);
          }}
        >
          {t('ask.skip')}
        </Button>
        <Button
          size="sm"
          disabled={
            pending ||
            (index === item.questions.length - 1 ? !allComplete : !complete(draft, question.type))
          }
          onClick={advance}
        >
          {t(
            pending
              ? 'ask.submitting'
              : index === item.questions.length - 1
                ? 'ask.submit'
                : 'ask.continue',
          )}
        </Button>
      </div>
    </Item>
  );
}

export function ToolQuestionPrompt({
  services,
  sessionId,
  running,
  runId,
  onStop,
  onActiveChange,
}: {
  services: DesktopApi;
  sessionId: string | null;
  running: boolean;
  runId: string | null;
  onStop(): void;
  onActiveChange?: (active: boolean) => void;
}) {
  const { t } = useTranslation('shell');
  const [items, setItems] = useState<ToolQuestion[]>([]);
  useEffect(() => {
    if (!sessionId || !running) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await services.listQuestions(sessionId);
        if (!disposed) setItems(result);
      } catch {
        /* 重读持久记录，不重新执行提问。 */
      }
      if (!disposed)
        timer = setTimeout(() => {
          void poll();
        }, 500);
    };
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [services, sessionId, running, runId]);
  const visible = running
    ? items.filter((item) => item.sessionId === sessionId && item.runId === runId)
    : [];
  const visibleIds = visible.map((item) => item.questionId).join('|');
  const [collapsed, setCollapsed] = useState(false);
  // 新一批问题到达时恢复卡片，避免用户以为询问已经结束。
  useEffect(() => {
    setCollapsed(false);
  }, [visibleIds]);
  useEffect(() => {
    onActiveChange?.(visible.length > 0);
  }, [onActiveChange, visible.length]);
  useEffect(() => () => onActiveChange?.(false), [onActiveChange]);
  if (!visible.length) return null;
  return (
    <section className="tool-approval-prompt ask-prompt" aria-label={t('ask.title')}>
      <div className="ask-cards" data-collapsed={collapsed}>
        {visible.map((item) => (
          <QuestionCard
            key={item.questionId}
            item={item}
            services={services}
            onStop={onStop}
            onCollapse={() => setCollapsed(true)}
            onAnswered={(id) =>
              setItems((previous) => previous.filter((value) => value.questionId !== id))
            }
          />
        ))}
      </div>
      {collapsed && (
        <button
          type="button"
          className="ask-resume"
          aria-label={t('ask.expand')}
          onClick={() => setCollapsed(false)}
        >
          <span className="ask-resume-dot" aria-hidden="true" />
          <span>{t('ask.pendingCard', { count: visible.length })}</span>
          <ChevronUp className="size-icon-sm" aria-hidden="true" />
        </button>
      )}
    </section>
  );
}
