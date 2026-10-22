import { Suspense, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, MessageCircleQuestion } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { AskAnswer, ToolQuestion } from '../../../../shared/contracts/tools/ask';
import { Item } from '../../components/ui/item';
import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/textarea';
import { AssistantMarkdown } from './assistant-markdown';

type Draft = { selected: string[]; custom: string; skipped: boolean };
const empty = (): Draft => ({ selected: [], custom: '', skipped: false });
const complete = (draft: Draft) =>
  draft.skipped || draft.selected.length > 0 || draft.custom.trim().length > 0;

function QuestionCard({
  item,
  services,
  onAnswered,
  onStop,
}: {
  item: ToolQuestion;
  services: DesktopApi;
  onAnswered(id: string): void;
  onStop(): void;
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
  const [remaining, setRemaining] = useState<number | null>(item.remainingMs);
  useEffect(() => {
    if (item.remainingMs === null) {
      setRemaining(null);
      return;
    }
    const start = performance.now();
    const update = () => setRemaining(Math.max(0, item.remainingMs! - (performance.now() - start)));
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [item.remainingMs]);
  const question = item.questions[index]!;
  const draft = drafts.get(question.id) ?? empty();
  const allComplete = item.questions.every((q) => complete(drafts.get(q.id) ?? empty()));
  const change = (value: Draft) => {
    setFailed(false);
    setDrafts((previous) => new Map(previous).set(question.id, value));
  };
  const submit = async () => {
    if (pending) return;
    if (!allComplete) {
      setIndex(item.questions.findIndex((q) => !complete(drafts.get(q.id) ?? empty())));
      return;
    }
    const answers: AskAnswer[] = item.questions.map((q) => {
      const value = drafts.get(q.id)!;
      return {
        id: q.id,
        selected: value.selected,
        ...(value.custom.trim() ? { custom: value.custom } : {}),
      };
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
    if (complete(draft)) setIndex((value) => value + 1);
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
      </div>
      <div className="ask-body" ref={bodyRef} aria-busy={pending}>
        {question.header && <p className="ask-header">{question.header}</p>}
        <div className="ask-question">
          <Suspense fallback={<p>{question.question}</p>}>
            <AssistantMarkdown content={question.question} streaming={false} />
          </Suspense>
        </div>
        {question.options.length > 0 && (
          <fieldset
            className="ask-options"
            disabled={pending || (question.type === 'single' && draft.custom.trim().length > 0)}
          >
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
                  onClick={() => {
                    if (
                      question.type === 'single' &&
                      draft.selected.includes(option.label) &&
                      index < item.questions.length - 1
                    )
                      setIndex((value) => value + 1);
                  }}
                  onChange={() => {
                    const selected =
                      question.type === 'multi'
                        ? draft.selected.includes(option.label)
                          ? draft.selected.filter((value) => value !== option.label)
                          : [...draft.selected, option.label]
                        : [option.label];
                    change({ ...draft, selected, skipped: false });
                    if (question.type === 'single' && index < item.questions.length - 1)
                      setIndex((value) => value + 1);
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
          </fieldset>
        )}
        <label className="ask-custom-label" htmlFor={`ask-custom-${item.questionId}`}>
          {t(question.type === 'text' ? 'ask.textAnswer' : 'ask.custom')}
        </label>
        <Textarea
          id={`ask-custom-${item.questionId}`}
          value={draft.custom}
          maxLength={2000}
          rows={2}
          disabled={pending || (question.type === 'single' && draft.selected.length > 0)}
          onChange={(event) =>
            change({
              ...draft,
              custom: event.target.value,
              selected: question.type === 'single' ? [] : draft.selected,
              skipped: false,
            })
          }
          onKeyDown={(event) => {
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
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              if (index === 0 || (index === item.questions.length - 1 && allComplete)) onStop();
              else setIndex((value) => value - 1);
            }
          }}
        />
        {(draft.selected.length > 0 || draft.custom.length > 0 || draft.skipped) && (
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
              {complete(drafts.get(q.id) ?? empty()) ? '✓' : '○'} {i + 1}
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
            change({ selected: [], custom: '', skipped: true });
            if (index < item.questions.length - 1) setIndex((value) => value + 1);
          }}
        >
          {t('ask.skip')}
        </Button>
        <Button
          size="sm"
          disabled={
            pending || (index === item.questions.length - 1 ? !allComplete : !complete(draft))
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
}: {
  services: DesktopApi;
  sessionId: string | null;
  running: boolean;
  runId: string | null;
  onStop(): void;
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
  if (!visible.length) return null;
  return (
    <section className="tool-approval-prompt ask-prompt" aria-label={t('ask.title')}>
      {visible.map((item) => (
        <QuestionCard
          key={item.questionId}
          item={item}
          services={services}
          onStop={onStop}
          onAnswered={(id) =>
            setItems((previous) => previous.filter((value) => value.questionId !== id))
          }
        />
      ))}
      <p className="ask-composer-hint">{t('ask.composerHint')}</p>
    </section>
  );
}
