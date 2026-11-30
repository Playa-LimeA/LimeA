import { Suspense, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  GraduationCap,
  MessageCircleQuestion,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { AskAnswer, ToolQuestion } from '../../../../shared/contracts/tools/ask';
import { Item } from '../../components/ui/item';
import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/textarea';
import { AssistantMarkdown } from './assistant-markdown';
import { PopQuizReviewCard } from './pop-quiz-review';

import { complete, draftAnswer, empty, skipQuestion, type Draft } from './question-draft';

function QuestionCard({
  item,
  services,
  onAnswered,
  onStop,
  onCollapse,
  onDismiss,
}: {
  item: ToolQuestion;
  services: DesktopApi;
  onAnswered(record: ToolQuestion): void;
  onStop(): void;
  onCollapse(): void;
  onDismiss(): void;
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
  const isQuiz = item.purpose === 'pop-quiz';
  const draft = drafts.get(question.id) ?? empty();
  const showNote = isQuiz || (!draft.other && draft.selected.length > 0);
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
  const changeOther = (other: boolean, custom: string) => {
    change({
      ...draft,
      ...(question.type === 'single' && other
        ? { selected: [], note: isQuiz ? draft.note : '' }
        : {}),
      other,
      custom,
      skipped: false,
    });
  };
  const submit = async (values: Map<string, Draft>) => {
    if (pending) return;
    const incomplete = item.questions.findIndex(
      (q) => !complete(values.get(q.id) ?? empty(), q.type),
    );
    if (incomplete !== -1) {
      setIndex(incomplete);
      return;
    }
    const answers: AskAnswer[] = item.questions.map((q) => {
      const value = values.get(q.id)!;
      return draftAnswer(q, value, isQuiz);
    });
    setPending(true);
    setFailed(false);
    try {
      const saved = await services.answerQuestion({ questionId: item.questionId, answers });
      onAnswered(saved);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };
  const advance = () => {
    if (index === item.questions.length - 1) {
      void submit(drafts);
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
  if (item.purpose === 'browser-assistance')
    return (
      <Item
        variant="outline"
        size="sm"
        className="tool-approval-card ask-card"
        data-question-id={item.questionId}
      >
        <div className="ask-heading">
          <h3>{t('browser.assistTitle')}</h3>
        </div>
        <div className="ask-body">
          <p>{question.question}</p>
          <p>{t('browser.assistWaiting')}</p>
        </div>
        {failed && <p role="alert">{t('browser.failed')}</p>}
        <div className="ask-actions">
          <Button variant="outline" disabled={pending} onClick={onStop}>
            {t('browser.assistStop')}
          </Button>
          <Button
            disabled={pending}
            onClick={() => {
              setPending(true);
              setFailed(false);
              void services
                .answerQuestion({
                  questionId: item.questionId,
                  answers: [{ id: 'browser-assist', selected: ['Continue'] }],
                })
                .then(onAnswered)
                .catch(() => setFailed(true))
                .finally(() => setPending(false));
            }}
          >
            {t('browser.assistContinue')}
          </Button>
        </div>
      </Item>
    );
  if (isQuiz && item.review)
    return (
      <PopQuizReviewCard
        item={item}
        onStop={onStop}
        onContinue={async () => {
          await services.continuePopQuiz({ questionId: item.questionId });
          onDismiss();
        }}
        onCollapse={onCollapse}
      />
    );
  return (
    <Item
      variant="outline"
      size="sm"
      className="tool-approval-card ask-card"
      data-question-id={item.questionId}
    >
      <div className="ask-heading">
        <h3>
          {isQuiz ? (
            <GraduationCap aria-hidden="true" className="size-icon-sm" />
          ) : (
            <MessageCircleQuestion aria-hidden="true" className="size-icon-sm" />
          )}
          {t(isQuiz ? 'popQuiz.title' : 'ask.title')}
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
            aria-label={t(isQuiz ? 'popQuiz.collapse' : 'ask.collapse')}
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
                      note:
                        !isQuiz && (question.type === 'single' || selected.length === 0)
                          ? ''
                          : draft.note,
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
            <div className="ask-option ask-other-option" data-selected={draft.other}>
              <label className="ask-other-choice">
                <input
                  type={question.type === 'multi' ? 'checkbox' : 'radio'}
                  name={`${item.questionId}-${question.id}`}
                  checked={draft.other}
                  onChange={(event) => changeOther(event.currentTarget.checked, '')}
                />
                <span className="ask-option-number" aria-hidden="true">
                  {question.options.length + 1}
                </span>
                <span className={isQuiz ? 'ask-option-title' : 'sr-only'}>{t('ask.other')}</span>
              </label>
              {!isQuiz && (
                <Textarea
                  className="ask-other-answer"
                  id={`ask-other-${item.questionId}`}
                  aria-label={t('ask.other')}
                  placeholder={t('ask.textAnswer')}
                  value={draft.custom}
                  maxLength={2000}
                  rows={1}
                  onChange={(event) => changeOther(true, event.target.value)}
                  onKeyDown={onTextKeyDown}
                />
              )}
            </div>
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
        {isQuiz && question.type !== 'text' && draft.other && (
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
        {question.type !== 'text' && showNote && (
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
        {isQuiz &&
          (draft.selected.length > 0 ||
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
        {isQuiz && (
          <Button size="sm" variant="ghost" disabled={pending} onClick={onStop}>
            {t('ask.stop')}
          </Button>
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => {
            const result = skipQuestion(item.questions, drafts, index);
            setFailed(false);
            setDrafts(result.drafts);
            if (result.outcome.kind === 'submit') void submit(result.drafts);
            else setIndex(result.outcome.index);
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
  onQuizContinueChange,
  onOpenDelegatedRole,
  onStopDelegated,
}: {
  services: DesktopApi;
  sessionId: string | null;
  running: boolean;
  runId: string | null;
  onStop(): void;
  onActiveChange?: (active: boolean) => void;
  onQuizContinueChange?: (runId: string | null) => void;
  onOpenDelegatedRole: (characterId: string) => void;
  onStopDelegated: () => void;
}) {
  const { t } = useTranslation('shell');
  const [items, setItems] = useState<ToolQuestion[]>([]);
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const dismiss = (id: string) =>
    setDismissed((previous) => new Set([...previous, id].slice(-256)));
  useEffect(() => {
    if (!sessionId) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const result = await services.listQuestions(sessionId);
        if (!disposed)
          setItems((previous) =>
            result.map((item) => {
              const saved = previous.find((value) => value.questionId === item.questionId);
              if (saved?.status === 'answered' && item.status === 'pending') return saved;
              if (saved?.review?.status === 'graded' && item.review?.status === 'checking')
                return saved;
              return item;
            }),
          );
      } catch {
        /* 重读持久记录，不重新执行提问。 */
        if (!disposed && !running)
          setItems((previous) =>
            previous.map((item) =>
              item.review?.status === 'checking'
                ? { ...item, review: { ...item.review, status: 'interrupted' } }
                : item,
            ),
          );
      }
      if (!disposed && running)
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
  const visible = items.filter(
    (item) =>
      item.sessionId === sessionId &&
      !dismissed.has(item.questionId) &&
      item.review?.continuedAt == null &&
      ((item.purpose === 'pop-quiz' && item.status === 'answered') ||
        (running && item.runId === runId && item.status === 'pending')),
  );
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
  const quizContinueRunId =
    running && visible.some((item) => item.runId === runId && item.review?.awaitingContinue)
      ? runId
      : null;
  useEffect(() => {
    onQuizContinueChange?.(quizContinueRunId);
  }, [onQuizContinueChange, quizContinueRunId]);
  if (!visible.length) return null;
  return (
    <section
      className="tool-approval-prompt ask-prompt"
      aria-label={t(
        visible.every((item) => item.purpose === 'pop-quiz') ? 'popQuiz.title' : 'ask.title',
      )}
    >
      <div className="ask-cards" data-collapsed={collapsed}>
        {visible.map((item) => {
          const role = item.delegatedTo;
          return role ? (
            <Item key={item.questionId} className="ask-card">
              <div className="ask-heading">
                <h3 role="status">
                  <MessageCircleQuestion aria-hidden="true" className="size-icon-md" />
                  {t('chat.team.workStatus.waiting-role')}
                </h3>
              </div>
              <div className="ask-actions">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => onOpenDelegatedRole(role.characterId)}
                >
                  {t('chat.team.openDelegatedRole')}
                </Button>
                <Button type="button" variant="ghost" onClick={onStopDelegated}>
                  {t('chat.stop')}
                </Button>
              </div>
            </Item>
          ) : (
            <QuestionCard
              key={item.questionId}
              item={item}
              services={services}
              onStop={onStop}
              onCollapse={() => setCollapsed(true)}
              onDismiss={() => dismiss(item.questionId)}
              onAnswered={(record) =>
                setItems((previous) =>
                  record.purpose === 'pop-quiz'
                    ? previous.map((value) =>
                        value.questionId === record.questionId ? record : value,
                      )
                    : previous.filter((value) => value.questionId !== record.questionId),
                )
              }
            />
          );
        })}
      </div>
      {collapsed && (
        <button
          type="button"
          className="ask-resume"
          aria-label={t(
            visible.every((item) => item.purpose === 'pop-quiz') ? 'popQuiz.expand' : 'ask.expand',
          )}
          onClick={() => setCollapsed(false)}
        >
          <span className="ask-resume-dot" aria-hidden="true" />
          <span>
            {t(
              visible.every((item) => item.purpose === 'pop-quiz')
                ? 'popQuiz.cards'
                : 'ask.pendingCard',
              { count: visible.length },
            )}
          </span>
          <ChevronUp className="size-icon-sm" aria-hidden="true" />
        </button>
      )}
    </section>
  );
}
