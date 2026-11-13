import { mcpErrorText } from '../../../../../../shared/mcp-errors';
import { Cable } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ToolInput, ToolOutput } from '../../../../components/ai-elements/tool';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';

export function McpRenderer(props: ToolRendererProps) {
  const { t, i18n } = useTranslation('shell');
  const en = i18n.resolvedLanguage?.startsWith('en');
  const result = props.view.result?.type === 'mcp' ? props.view.result : undefined;
  return (
    <ToolLayout
      {...props}
      renderer="mcp"
      icon={<Cable />}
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
                    <p>
                      {en ? 'Some content was omitted or truncated: ' : '部分内容已省略或截断：'}
                      {result.omitted.join(', ')}
                    </p>
                  )}
                </>
              ) : undefined
            }
            errorText={
              props.view.status === 'unknown'
                ? en
                  ? 'The remote result is unknown. Review it in MCP settings before further writes.'
                  : '远程结果未知，请在 MCP 设置中核对后再进行写操作。'
                : props.view.errorCode
                  ? mcpErrorText(props.view.errorCode, en)
                  : undefined
            }
          />
        </>
      )}
    />
  );
}
