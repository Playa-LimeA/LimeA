import { Circle, CircleCheck, CircleDot, ListChecks } from 'lucide-react';
import { ScrapbookIcon } from '../../../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';

/**
 * 待办卡片：模型这一轮把计划改成了什么。
 *
 * 结果摘要里已经带完整列表，不需要再去取一次执行结果。
 */
export function TodoRenderer(props: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const result = props.view.result?.type === 'todo' ? props.view.result : undefined;
  const items = result?.items ?? [];
  const progress = result
    ? t('chat.tools.todoProgress', { done: result.summary.done, total: result.summary.total })
    : t('chat.tools.waitingInput');

  return (
    <ToolLayout
      {...props}
      icon={<ScrapbookIcon fallback={ListChecks} name="todo" />}
      kindLabel={t('chat.tools.todo')}
      primaryText={progress}
      renderer="todo"
      renderContent={() => (
        <ul className="chat-tool-todo-list">
          {items.length === 0 ? (
            <li className="chat-tool-note">{t('chat.tools.todoEmpty')}</li>
          ) : (
            items.map((item) => (
              <li className="chat-tool-todo-item" data-state={item.state} key={item.id}>
                {item.state === 'done' ? (
                  <CircleCheck aria-hidden="true" />
                ) : item.state === 'active' ? (
                  <CircleDot aria-hidden="true" />
                ) : (
                  <Circle aria-hidden="true" />
                )}
                <span>{item.content}</span>
              </li>
            ))
          )}
        </ul>
      )}
    />
  );
}
