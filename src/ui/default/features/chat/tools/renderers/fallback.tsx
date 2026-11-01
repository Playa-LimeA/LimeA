import { Wrench } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ToolInput, ToolOutput } from '../../../../components/ai-elements/tool';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';

/** 未识别工具只读公开摘要，不按名称猜执行器，也不调用 Read 详情接口。 */
export function FallbackRenderer(props: ToolRendererProps) {
  const { t } = useTranslation('shell');
  return (
    <ToolLayout
      {...props}
      renderer="fallback"
      icon={<Wrench />}
      kindLabel={t('chat.tools.tool')}
      primaryText={
        props.view.result?.type === 'plugin'
          ? props.view.result.title
          : props.view.name.startsWith('plugin_')
            ? t('chat.tools.pluginInteraction')
            : props.view.name
      }
      renderContent={() => (
        <>
          <ToolInput
            label={t('chat.tools.parameters')}
            input={props.view.input}
            rawText={props.view.inputText}
          />
          <ToolOutput
            label={t('chat.tools.summary')}
            output={props.view.result}
            errorText={props.view.errorCode ? t('chat.tools.genericFailure') : undefined}
          />
        </>
      )}
    />
  );
}
