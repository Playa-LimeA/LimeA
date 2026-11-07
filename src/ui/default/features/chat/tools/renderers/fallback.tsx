import { Wrench } from 'lucide-react';
import { useContext, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ToolInput, ToolOutput } from '../../../../components/ai-elements/tool';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';
import { PluginToolPresentationContext } from '../../../../../../plugins/renderer/tool-presentation';

/** 未识别工具只读公开摘要，不按名称猜执行器，也不调用 Read 详情接口。 */
export function FallbackRenderer(props: ToolRendererProps) {
  const { t } = useTranslation('shell');
  const presentation = useContext(PluginToolPresentationContext).get(props.view.name);
  const [failedIcon, setFailedIcon] = useState('');
  const iconUrl = presentation?.iconUrl;
  const primaryText =
    presentation?.title ??
    (props.view.result?.type === 'plugin'
      ? props.view.result.title
      : props.view.name.startsWith('plugin_')
        ? t('chat.tools.pluginInteraction')
        : props.view.name);
  return (
    <ToolLayout
      {...props}
      renderer={presentation ? 'plugin' : 'fallback'}
      icon={
        iconUrl && failedIcon !== iconUrl ? (
          <img src={iconUrl} alt="" onError={() => setFailedIcon(iconUrl)} />
        ) : (
          <Wrench />
        )
      }
      kindLabel={presentation?.pluginName ?? t('chat.tools.tool')}
      primaryText={primaryText}
      accessibleName={presentation ? `${presentation.pluginName} · ${primaryText}` : undefined}
      title={presentation ? `${presentation.pluginName} · ${primaryText}` : undefined}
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
            errorText={
              props.view.errorCode
                ? t(
                    props.view.status === 'unknown'
                      ? 'chat.tools.errors.tool-result-unknown'
                      : props.view.errorCode === 'connection-write-in-progress'
                        ? 'chat.tools.errors.connection-write-in-progress'
                        : props.view.errorCode === 'connection-capability-denied'
                          ? 'chat.tools.errors.connection-capability-denied'
                          : props.view.errorCode === 'connection-reauthorization-required'
                            ? 'chat.tools.errors.connection-reauthorization-required'
                            : props.view.errorCode === 'connection-rate-limited'
                              ? 'chat.tools.errors.connection-rate-limited'
                              : 'chat.tools.genericFailure',
                  )
                : undefined
            }
          />
        </>
      )}
    />
  );
}
