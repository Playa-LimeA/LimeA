import { GraduationCap } from 'lucide-react';
import { ScrapbookIcon } from '../../../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import type { PopQuizInput } from '../../../../../../shared/contracts/tools/pop-quiz';
import { QuizVerdict } from '../../pop-quiz-review';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';

export function PopQuizRenderer(props: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const input = props.view.input as PopQuizInput | undefined;
  const result = props.view.result?.type === 'pop-quiz-answer' ? props.view.result : undefined;
  const graded = props.view.result?.type === 'pop-quiz-graded' ? props.view.result : undefined;
  const savedGrades = graded?.grades ?? props.view.savedQuizGrades;
  if (input?.action === 'grade')
    return (
      <ToolLayout
        {...props}
        renderer="pop-quiz-grading"
        icon={<ScrapbookIcon name="review" fallback={GraduationCap} />}
        kindLabel={t('popQuiz.grading')}
        primaryText={t('popQuiz.questionCount', {
          count: savedGrades?.length ?? input.grades?.length ?? 0,
        })}
        renderContent={() => (
          <div className="quiz-review-results">
            {savedGrades?.map((grade) => (
              <section key={grade.id} className="quiz-review-question" data-verdict={grade.verdict}>
                <QuizVerdict verdict={grade.verdict} />
                <p>{grade.explanation}</p>
                {grade.referenceAnswer && (
                  <p>
                    {t('popQuiz.referenceAnswer')}：{grade.referenceAnswer}
                  </p>
                )}
              </section>
            ))}
          </div>
        )}
      />
    );
  return (
    <ToolLayout
      {...props}
      renderer="pop-quiz"
      icon={<ScrapbookIcon name="knowledge" fallback={GraduationCap} />}
      kindLabel={t('popQuiz.toolName')}
      primaryText={t('popQuiz.questionCount', { count: input?.questions?.length ?? 0 })}
      renderContent={() => (
        <div className="ask-history">
          {result?.source === 'timeout' && (
            <p className="chat-tool-note">{t('popQuiz.timedOut')}</p>
          )}
          {input?.questions?.map((question) => {
            const answer = result?.answers.find((value) => value.id === question.id);
            return (
              <div key={question.id}>
                <h4>{question.question}</h4>
                <p>
                  {answer
                    ? [
                        ...answer.selected,
                        ...(answer.custom ? [answer.custom] : []),
                        ...(answer.note ? [`${t('ask.notePrefix')}${answer.note}`] : []),
                      ].join('\n') || t('popQuiz.skipped')
                    : t(props.view.questionPending ? 'popQuiz.pending' : 'popQuiz.unanswered')}
                </p>
              </div>
            );
          })}
          {result?.source === 'user' && (
            <p className="chat-tool-note">{t('popQuiz.sentForGrading')}</p>
          )}
          {props.view.errorCode && <p className="chat-tool-note">{t('popQuiz.toolFailed')}</p>}
        </div>
      )}
    />
  );
}
