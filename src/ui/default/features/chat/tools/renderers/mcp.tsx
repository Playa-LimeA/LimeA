import { mcpErrorKey } from '../../../../../../shared/mcp-errors';
import { Cable } from 'lucide-react';
import { ScrapbookIcon } from '../../../../components/scrapbook-icon';
import { useTranslation } from 'react-i18next';
import { ToolInput, ToolOutput } from '../../../../components/ai-elements/tool';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';

export function McpRenderer(props: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const result = props.view.result?.type === 'mcp' ? props.view.result : undefined;
  return (
    <ToolLayout
      {...props}
      renderer="mcp"
      icon={<ScrapbookIcon fallback={Cable} name="mcp" />}
      kindLabel="MCP"
      primaryText={result ? `${result.serverName} / ${result.toolName}` : 'MCP'}
      renderContent={() => (
        <>
          <ToolInput
            label={t('chat.tools.parameters')}
            input={props.view.input}
            rawText={props.view.inputText}
          />
          <ToolOutput
            label={t('chat.tools.result')}
            output={
              result ? (
                <>
                  {result.text.map((text, i) => (
                    <pre key={i}>{text}</pre>
                  ))}
                  {result.structuredContent !== undefined && (
                    <pre>{JSON.stringify(result.structuredContent, null, 2)}</pre>
                  )}
                  {(result.truncated || result.omitted.length > 0) && (
                    <p>{t('mcp.omittedContent', { types: result.omitted.join(', ') })}</p>
                  )}
                </>
              ) : undefined
            }
            errorText={
              props.view.status === 'unknown'
                ? t('mcp.reviewUnknownResult')
                : props.view.errorCode
                  ? t(mcpErrorKey(props.view.errorCode))
                  : undefined
            }
          />
        </>
      )}
    />
  );
}
