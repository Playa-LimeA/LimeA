import { isAgentTool } from '../../../../../../shared/contracts/subagents';
import { useContext } from 'react';
import { Bot } from 'lucide-react';
import { ScrapbookIcon } from '../../../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';
import { SubagentUiContext } from '../../subagent-context';
import { Button } from '../../../../components/ui/button';

export function SubagentsRenderer(props: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const context = useContext(SubagentUiContext);
  const result = props.view.result?.type === 'subagents' ? props.view.result : null;
  return (
    <ToolLayout
      {...props}
      renderer="subagents"
      icon={<ScrapbookIcon fallback={Bot} name="subagent" />}
      kindLabel={t('subagents.title')}
      primaryText={
        isAgentTool(props.view.name) ? t(`subagents.${props.view.name}`) : t('subagents.title')
      }
      renderContent={() => (
        <div>
          {result?.tasks.map((saved) => {
            const live = context?.snapshot.tasks.find((task) => task.taskId === saved.taskId);
            const task = live ?? saved;
            return (
              <div className="subagent-message" key={task.taskId}>
                <div className="flex items-center justify-between gap-2">
                  <span>
                    {task.title} ·{' '}
                    {live
                      ? t(`subagents.${live.phase ?? live.status}`)
                      : t('subagents.recordedStatus', { status: t(`subagents.${saved.status}`) })}
                  </span>
                  {context && (
                    <Button variant="outline" size="sm" onClick={() => context.open(task.taskId)}>
                      {t('subagents.details')}
                    </Button>
                  )}
                </div>
                {task.result && <p className="whitespace-pre-wrap">{task.result}</p>}
                {task.errorCode && <p role="alert">{task.errorCode}</p>}
              </div>
            );
          })}
          {props.view.errorCode && (
            <p role="alert">{props.view.errorMessage ?? props.view.errorCode}</p>
          )}
          {result?.note && <p>{result.note}</p>}
        </div>
      )}
    />
  );
}
