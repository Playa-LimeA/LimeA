import { MessageCircleQuestion } from 'lucide-react';
import { ScrapbookIcon } from '../../../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import type { AskInput } from '../../../../../../shared/contracts/tools/ask';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';
export function AskRenderer(props: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const input = props.view.input as AskInput | undefined;
  const result = props.view.result?.type === 'ask-answer' ? props.view.result : undefined;
  return (
    <ToolLayout
      {...props}
      renderer="ask"
      icon={<ScrapbookIcon fallback={MessageCircleQuestion} name="help" />}
      kindLabel={t('ask.toolName')}
      primaryText={t('ask.questionCount', { count: input?.questions.length ?? 0 })}
      renderContent={() => (
        <div className="ask-history">
          {result?.source === 'timeout' && <p className="chat-tool-note">{t('ask.timedOut')}</p>}
          {input?.questions.map((question) => {
            const answer = result?.answers.find((value) => value.id === question.id);
            const source = result?.answerSources?.find((value) => value.id === question.id)?.source;
            return (
              <div key={question.id}>
                <h4>{question.question}</h4>
                {source && (
                  <small>
                    {t(
                      source === 'role'
                        ? 'chat.team.workAnswerFromRole'
                        : 'chat.team.workAnswerFromUser',
                    )}
                  </small>
                )}
                <p>
                  {answer
                    ? [
                        ...answer.selected,
                        ...(answer.custom ? [answer.custom] : []),
                        ...(answer.note ? [`${t('ask.notePrefix')}${answer.note}`] : []),
                      ].join('\n') || t('ask.skipped')
                    : t(props.view.questionPending ? 'ask.pending' : 'ask.unanswered')}
                </p>
              </div>
            );
          })}
          {props.view.errorCode && <p className="ask-error">{t('ask.toolFailed')}</p>}
        </div>
      )}
    />
  );
}
