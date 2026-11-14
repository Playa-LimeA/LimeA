import { Fragment, type ReactNode } from 'react';
import { ScanLine } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  inputContextOffset,
  type MessageInputContext,
} from '../../../../shared/contracts/message-input-context';
import { KnowledgeInputContext } from '../knowledge/knowledge-input-context';
import { Button } from '../../components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { annotationMessageTitles, type AnnotationMessageTitle } from './annotation-message-title';
import './user-message-content.css';

function AnnotationTitle({
  count,
  listOnly,
  index,
}: Pick<AnnotationMessageTitle, 'count' | 'listOnly'> & { index: string }) {
  const { t } = useTranslation('shell');
  const label = t('annotation.messageRegion', { index });
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button type="button" size="sm" variant="ghost" className="annotation-message-label">
          <ScanLine aria-hidden="true" className="size-icon-sm" />
          <span>{label}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="annotation-message-popover" aria-label={label}>
        <strong>{t('annotation.count', { count })}</strong>
        <p>{t('annotation.messageCoordinates')}</p>
        {listOnly && <p>{t('annotation.messageListOnly')}</p>}
      </PopoverContent>
    </Popover>
  );
}

/** 展示层合并标签；不改写正文、发送内容或复制来源。 */
export function UserMessageContent({
  content,
  inputContext,
}: {
  content: string;
  inputContext?: MessageInputContext;
}) {
  const contextOffset = inputContext ? inputContextOffset(content, inputContext) : undefined;
  const titles = annotationMessageTitles(content).filter(
    ({ start, entries }) =>
      contextOffset === undefined ||
      ![{ start, end: entries[0]!.start }, ...entries].some(
        ({ start, end }) => contextOffset > start && contextOffset < end,
      ),
  );
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let contextInserted = false;
  function appendText(end: number) {
    if (
      inputContext &&
      contextOffset !== undefined &&
      !contextInserted &&
      contextOffset >= cursor &&
      contextOffset <= end
    ) {
      nodes.push(
        <Fragment key={`context-${cursor}`}>
          {content.slice(cursor, contextOffset)}
          <KnowledgeInputContext context={inputContext} />
          {content.slice(contextOffset, end)}
        </Fragment>,
      );
      contextInserted = true;
    } else nodes.push(content.slice(cursor, end));
    cursor = end;
  }
  for (const title of titles) {
    appendText(title.start);
    cursor = title.entries[0]!.start;
    for (const entry of title.entries) {
      appendText(entry.start);
      nodes.push(
        <Fragment key={`annotation-${entry.start}`}>
          <AnnotationTitle count={title.count} listOnly={title.listOnly} index={entry.index} />
          {` ${entry.note}`}
        </Fragment>,
      );
      cursor = entry.end;
    }
  }
  appendText(content.length);
  return <>{nodes}</>;
}
