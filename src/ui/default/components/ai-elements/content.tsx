import { useEffect, useState } from 'react';
import { cjk } from '@streamdown/cjk';
import { Streamdown, type CodeHighlighterPlugin, type Components } from 'streamdown';
import { FileIcon } from '../file-icon';

// 正文和工具代码共享一个延迟入口，复用 Streamdown，避免分包把共同依赖拉进主入口。
export { CodeBlock } from 'streamdown';

const markdownComponents: Components = {
  inlineCode: ({ children, className, ...props }) => {
    const path = typeof children === 'string' ? children.trim() : '';
    const looksLikeFile =
      path.length > 0 &&
      path.length < 180 &&
      !/[\s`]/.test(path) &&
      (path.includes('/') || path.includes('\\') || /\.[a-z0-9]{1,12}$/i.test(path));
    return looksLikeFile ? (
      <code {...props} className={`${className ?? ''} chat-file-token`}>
        <FileIcon path={path} size="var(--ui-icon-sm)" />
        <span>{children}</span>
      </code>
    ) : (
      <code {...props} className={className}>
        {children}
      </code>
    );
  },
};

export function AssistantMarkdown({ content, streaming }: { content: string; streaming: boolean }) {
  const [highlighter, setHighlighter] = useState<CodeHighlighterPlugin | null>(null);
  const needsCodeHighlighter = /```/.test(content);
  useEffect(() => {
    if (!needsCodeHighlighter || highlighter) return;
    let active = true;
    void import('@streamdown/code')
      .then(({ code }) => {
        if (active) setHighlighter(code);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [highlighter, needsCodeHighlighter]);

  return (
    <Streamdown
      className="chat-markdown"
      components={markdownComponents}
      mode={streaming ? 'streaming' : 'static'}
      plugins={highlighter ? { code: highlighter, cjk } : { cjk }}
    >
      {content}
    </Streamdown>
  );
}
