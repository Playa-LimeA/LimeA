import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import {
  askQuestionViews,
  type AskInput,
  type AskResult,
} from '../../../../shared/contracts/tools/ask';
import type { ChatToolView } from '../../../../shared/contracts/tools/tool';
import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/textarea';
import { complete, draftAnswer, empty, type Draft } from '../chat/question-draft';

const focusAnswer = (node: HTMLTextAreaElement | null) => {
  node?.focus();
};

function ChoiceLetter({ index }: { index: number }) {
  return (
    <span className="team-ask-letter" aria-hidden="true">
      {String.fromCharCode(65 + index)}
    </span>
  );
}

function AnswerLine({ text, index = -1 }: { text: string; index?: number }) {
  return (
    <div className="team-ask-answer">
      {index >= 0 && <ChoiceLetter index={index} />}
      <span>{text}</span>
    </div>
  );
}

export function TeamQuestion({
  tool,
  interactive,
  services,
}: {
  tool: ChatToolView;
  interactive: boolean;
  services: Pick<DesktopApi, 'answerQuestion'>;
}) {
  const { t } = useTranslation('shell');
  const [drafts, setDrafts] = useState<Map<string, Draft>>(() => new Map());
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [receipt, setReceipt] = useState<AskResult>();
  const submitting = useRef(false);
  const input = tool.input as AskInput | undefined;
  const questions = input ? askQuestionViews(input) : [];
  const result =
    tool.result?.type === 'ask-answer' ? tool.result : (tool.savedAskResult ?? receipt);
  const stopped = ['cancelled', 'unknown', 'failed'].includes(tool.status);
  if (result || stopped)
    return (
      <div className="team-bubble team-ask-settled">
        {questions.map((q) => {
          const answer = result?.answers.find((entry) => entry.id === q.id);
          return (
            <div key={q.id}>
              <strong>{q.question}</strong>
              {answer?.selected.map((label) => (
                <AnswerLine
                  key={label}
                  text={label}
                  index={q.options.findIndex((option) => option.label === label)}
                />
              ))}
              {answer?.custom && (
                <AnswerLine
                  text={answer.custom}
                  index={q.type === 'text' ? -1 : q.options.length}
                />
              )}
              {answer?.note && <p>{answer.note}</p>}
              {answer && !answer.selected.length && !answer.custom && !answer.note && (
                <p>{t('ask.skipped')}</p>
              )}
            </div>
          );
        })}
        {result?.source === 'timeout' && <p>{t('ask.timedOut')}</p>}
        {stopped && <p>{t('ask.toolFailed')}</p>}
      </div>
    );
  if (!questions.length || !tool.questionPending || tool.status !== 'running') return null;
  const oneTap = questions.length === 1 && questions[0]!.type === 'single';
  const ready = (values: Map<string, Draft>) =>
    questions.every((q) => complete(values.get(q.id) ?? empty(), q.type));
  async function submit(values: Map<string, Draft>) {
    if (!interactive || submitting.current || !ready(values)) return;
    submitting.current = true;
    setSending(true);
    setFailed(false);
    try {
      const saved = await services.answerQuestion({
        questionId: tool.executionId,
        answers: questions.map((q) => draftAnswer(q, values.get(q.id)!)),
      });
      if (saved.status === 'answered' && saved.answers)
        setReceipt({ type: 'ask-answer', source: 'user', answers: saved.answers });
    } catch {
      setFailed(true);
    } finally {
      submitting.current = false;
      setSending(false);
    }
  }
  function update(id: string, draft: Draft, send = false) {
    const next = new Map(drafts).set(id, draft);
    setDrafts(next);
    setFailed(false);
    if (send) void submit(next);
  }
  return (
    <form
      className="team-bubble team-ask"
      aria-label={t('ask.title')}
      aria-busy={sending}
      onSubmit={(event) => {
        event.preventDefault();
        void submit(drafts);
      }}
    >
      {questions.map((q) => {
        const draft = drafts.get(q.id) ?? empty();
        const multi = q.type === 'multi';
        return (
          <fieldset key={q.id} disabled={sending || !interactive}>
            <legend>
              <span className="team-ask-heading">
                {q.question}
                <button
                  type="button"
                  className="team-ask-skip"
                  disabled={sending || !interactive}
                  aria-pressed={draft.skipped}
                  onClick={() => update(q.id, { ...empty(), skipped: !draft.skipped }, oneTap)}
                >
                  {t('ask.skip')}
                </button>
              </span>
            </legend>
            {q.options.map((option, i) => (
              <button
                type="button"
                className="team-ask-choice"
                key={option.label}
                aria-pressed={draft.selected.includes(option.label)}
                onClick={() => {
                  let selected = [option.label];
                  if (multi)
                    selected = draft.selected.includes(option.label)
                      ? draft.selected.filter((label) => label !== option.label)
                      : [...draft.selected, option.label];
                  update(q.id, { ...(multi ? draft : empty()), selected, skipped: false }, oneTap);
                }}
              >
                <ChoiceLetter index={i} />
                <span>
                  {option.label}
                  {option.recommended && <small>{t('ask.recommended')}</small>}
                </span>
              </button>
            ))}
            {q.type !== 'text' && (
              <div className="team-ask-other-row">
                <button
                  type="button"
                  className="team-ask-choice team-ask-other"
                  aria-label={t('ask.otherLabel')}
                  aria-pressed={draft.other}
                  onClick={() =>
                    update(q.id, {
                      ...(multi ? draft : empty()),
                      other: !draft.other,
                      custom: '',
                      skipped: false,
                    })
                  }
                >
                  <ChoiceLetter index={q.options.length} />
                  {!draft.other && t('ask.otherLabel')}
                </button>
                {draft.other && (
                  <Textarea
                    className="team-ask-other-answer"
                    aria-label={t('ask.other')}
                    placeholder={t('ask.otherLabel')}
                    maxLength={2000}
                    ref={focusAnswer}
                    value={draft.custom}
                    rows={1}
                    onChange={(event) => update(q.id, { ...draft, custom: event.target.value })}
                  />
                )}
              </div>
            )}
            {q.type === 'text' && (
              <Textarea
                aria-label={q.question}
                placeholder={t('ask.textAnswer')}
                maxLength={2000}
                value={draft.custom}
                rows={2}
                onChange={(event) =>
                  update(q.id, { ...draft, custom: event.target.value, skipped: false })
                }
              />
            )}
            {!oneTap && draft.selected.length > 0 && !draft.other && (
              <Textarea
                aria-label={t('ask.custom')}
                placeholder={t('ask.custom')}
                rows={1}
                maxLength={2000}
                value={draft.note}
                onChange={(event) => update(q.id, { ...draft, note: event.target.value })}
              />
            )}
          </fieldset>
        );
      })}
      {failed && <p role="alert">{t('ask.submitFailed')}</p>}
      {(!oneTap || drafts.get(questions[0]!.id)?.other || failed) && (
        <Button size="sm" type="submit" disabled={sending || !interactive || !ready(drafts)}>
          {t(sending ? 'ask.submitting' : 'ask.submit')}
        </Button>
      )}
    </form>
  );
}
