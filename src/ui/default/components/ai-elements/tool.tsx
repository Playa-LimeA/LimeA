/**
 * Derived from vercel/ai-elements, packages/elements/src/tool.tsx
 * Revision: 1310612d305d6c2694a920ff87e38a74ec859e61
 * Copyright 2023 Vercel, Inc. Licensed under Apache-2.0.
 * Modified by LimeA: retain only ToolInput/ToolOutput; localize labels, apply theme tokens,
 * use the installed Streamdown CodeBlock, accept partial input, and suppress output on errors.
 * See LICENSES/AI-Elements-LICENSE.txt and NOTICE.
 */
import { isValidElement, lazy, Suspense, type ComponentProps, type ReactNode } from 'react';

// 工具默认收起；代码展示继续复用现成能力，但不把其依赖提前放进工作区入口。
const CodeBlock = lazy(() => import('./content').then((module) => ({ default: module.CodeBlock })));

type ToolInputProps = ComponentProps<'div'> & { input: unknown; label: string; rawText?: string };

export function ToolInput({ input, label, rawText, className, ...props }: ToolInputProps) {
  const code = input === undefined ? (rawText ?? '') : JSON.stringify(input, null, 2);
  return (
    <div className={`chat-tool-section ${className ?? ''}`} {...props}>
      <h4 className="chat-tool-detail-label">{label}</h4>
      <Suspense fallback={<pre>{code}</pre>}>
        <CodeBlock className="chat-tool-code" code={code} language="json" lineNumbers={false} />
      </Suspense>
    </div>
  );
}

type ToolOutputProps = ComponentProps<'div'> & {
  output?: unknown;
  errorText?: string | undefined;
  label: string;
};

export function ToolOutput({ output, errorText, label, className, ...props }: ToolOutputProps) {
  if (output === undefined && !errorText) return null;
  let content: ReactNode;
  if (errorText)
    content = (
      <p className="chat-tool-error" role="alert">
        {errorText}
      </p>
    );
  else if (isValidElement(output)) content = output;
  else
    content = (
      <Suspense
        fallback={
          <pre>{typeof output === 'string' ? output : JSON.stringify(output, null, 2)}</pre>
        }
      >
        <CodeBlock
          className="chat-tool-code"
          code={typeof output === 'string' ? output : JSON.stringify(output, null, 2)}
          language={typeof output === 'string' ? 'text' : 'json'}
          lineNumbers={false}
        />
      </Suspense>
    );
  return (
    <div className={`chat-tool-section ${className ?? ''}`} {...props}>
      <h4 className="chat-tool-detail-label">{label}</h4>
      {content}
    </div>
  );
}
