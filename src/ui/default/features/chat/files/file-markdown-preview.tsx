import { useLayoutEffect, useRef } from 'react';
import { AssistantMarkdown } from '../../../components/ai-elements/content';

/** 复用聊天的静态 Markdown 渲染、主题排版和内容清理；仅接收已有的有界文件片段。 */
export function FileMarkdownPreview({
  content,
  initialScroll,
  onScroll,
}: {
  content: string;
  initialScroll: number;
  onScroll: (top: number) => void;
}) {
  const scroll = useRef<HTMLDivElement>(null);
  const initial = useRef(initialScroll);
  useLayoutEffect(() => {
    scroll.current?.scrollTo(0, initial.current);
  }, []);
  return (
    <div
      className="file-markdown-scroll"
      ref={scroll}
      tabIndex={0}
      onScroll={(event) => onScroll(event.currentTarget.scrollTop)}
    >
      <div className="chat-assistant-content file-markdown-content">
        <AssistantMarkdown content={content} streaming={false} />
      </div>
    </div>
  );
}
