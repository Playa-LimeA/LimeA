import { Suspense, useRef, useState } from 'react';
import { Check, CircleHelp, GraduationCap, LoaderCircle, X, ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ToolQuestion } from '../../../../shared/contracts/tools/ask';
import type { PopQuizGrade } from '../../../../shared/contracts/tools/pop-quiz';
import { Item } from '../../components/ui/item';
import { Button } from '../../components/ui/button';
import { AssistantMarkdown } from './assistant-markdown';

export function QuizVerdict({ verdict }: { verdict: PopQuizGrade['verdict'] }) {
  const { t } = useTranslation('shell');
  const Icon = verdict === 'correct' ? Check : verdict === 'incorrect' ? X : CircleHelp;
  return (
    <span className="quiz-verdict" data-verdict={verdict}>
      <Icon aria-hidden="true" className="size-icon-sm" />
      {t(`popQuiz.${verdict}`)}
    </span>
  );
}

function QuizText({ text }: { text: string }) {
  return (
    <Suspense fallback={<p>{text}</p>}>
      <AssistantMarkdown content={text} streaming={false} />
    </Suspense>
  );
}

export function PopQuizReviewCard({
  item,
  onStop,
  onContinue,
  onCollapse,
}: {
  item: ToolQuestion;
  onStop(): void;
  onContinue(): Promise<void>;
  onCollapse(): void;
}) {
  const { t } = useTranslation('shell');
  const review = item.review!;
  const checking = review.status === 'checking';
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const continuing = useRef(false);
  const continueLearning = async () => {
    if (continuing.current) return;
    continuing.current = true;
    setPending(true);
    setFailed(false);
    try {
      await onContinue();
    } catch {
      setFailed(true);
    } finally {
      continuing.current = false;
      setPending(false);
    }
  };
  return (
    <Item
      variant="outline"
      size="sm"
      className="tool-approval-card ask-card quiz-review-card"
      data-question-id={item.questionId}
      data-phase={review.status}
    >
      <div className="ask-heading">
        <h3>
          <GraduationCap aria-hidden="true" className="size-icon-sm" />
          {t(checking ? 'popQuiz.title' : 'popQuiz.reviewTitle')}
        </h3>
        <div className="ask-heading-actions">
          <Button
            size="icon"
            variant="ghost"
            aria-label={t('popQuiz.collapse')}
            onClick={onCollapse}
          >
            <ChevronDown className="size-icon-sm" />
          </Button>
        </div>
      </div>
      <div className="ask-body">
        <div className="quiz-review-status" role="status" aria-live="polite" aria-busy={checking}>
          {checking && <LoaderCircle aria-hidden="true" className="quiz-review-spinner" />}
          <span>
            {t(
              checking
                ? 'popQuiz.checking'
                : review.status === 'graded'
                  ? 'popQuiz.checked'
                  : 'popQuiz.interrupted',
              { name: review.reviewerName },
            )}
          </span>
        </div>
        {review.awaitingContinue && <p className="ask-hint">{t('popQuiz.waitingContinue')}</p>}
        <div className="quiz-review-results">
          {item.questions.map((question, index) => {
            const grade = review.grades?.find((value) => value.id === question.id);
            const answer = item.answers?.find((value) => value.id === question.id);
            const answerText = answer
              ? [...answer.selected, ...(answer.custom ? [answer.custom] : [])].join('、')
              : '';
            return (
              <section
                key={question.id}
                className="quiz-review-question"
                data-verdict={grade?.verdict}
              >
                <div className="quiz-review-question-heading">
                  <span>{t('ask.questionNumber', { count: index + 1 })}</span>
                  {grade && <QuizVerdict verdict={grade.verdict} />}
                </div>
                <QuizText text={question.question} />
                <div className="quiz-review-answer">
                  <span>{t('popQuiz.yourAnswer')}</span>
                  <p>{answerText || t('popQuiz.skipped')}</p>
                  {answer?.note && (
                    <p>
                      {t('ask.notePrefix')}
                      {answer.note}
                    </p>
                  )}
                </div>
                {grade?.referenceAnswer && (
                  <div className="quiz-review-answer">
                    <span>{t('popQuiz.referenceAnswer')}</span>
                    <QuizText text={grade.referenceAnswer} />
                  </div>
                )}
                {grade && (
                  <div className="quiz-review-explanation">
                    <QuizText text={grade.explanation} />
                  </div>
                )}
              </section>
            );
          })}
        </div>
        {failed && (
          <p role="alert" className="ask-error">
            {t('popQuiz.continueFailed')}
          </p>
        )}
      </div>
      <div className="ask-actions quiz-review-actions">
        {(checking || review.awaitingContinue) && (
          <Button size="sm" variant="ghost" onClick={onStop}>
            {t('ask.stop')}
          </Button>
        )}
        {!checking && (
          <Button size="sm" disabled={pending} onClick={() => void continueLearning()}>
            {t(pending ? 'popQuiz.continuing' : 'popQuiz.continueLearning')}
          </Button>
        )}
      </div>
    </Item>
  );
}
