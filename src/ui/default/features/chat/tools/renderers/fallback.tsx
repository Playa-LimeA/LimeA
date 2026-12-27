import { Wrench } from 'lucide-react';
import { ScrapbookIcon } from '../../../../components/scrapbook-icon';
import { useContext, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ToolInput, ToolOutput } from '../../../../components/ai-elements/tool';
import { ToolLayout } from '../tool-layout';
import type { ToolRendererProps } from '../types';
import { PluginToolPresentationContext } from '../../../../../../plugins/renderer/tool-presentation';

const errorKeys = {
  'connection-invalid-write': 'chat.tools.errors.connection-invalid-write',
  'connection-write-rejected': 'chat.tools.errors.connection-write-rejected',
  'connection-write-denied': 'chat.tools.errors.connection-write-denied',
  'connection-object-unavailable': 'chat.tools.errors.connection-object-unavailable',
  'connection-write-in-progress': 'chat.tools.errors.connection-write-in-progress',
  'connection-capability-denied': 'chat.tools.errors.connection-capability-denied',
  'connection-reauthorization-required': 'chat.tools.errors.connection-reauthorization-required',
  'connection-rate-limited': 'chat.tools.errors.connection-rate-limited',
} as const;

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
  const code = props.view.errorCode;
  const errorKey =
    props.view.status === 'unknown'
      ? 'chat.tools.errors.tool-result-unknown'
      : !code
        ? undefined
        : Object.hasOwn(errorKeys, code)
          ? errorKeys[code as keyof typeof errorKeys]
          : 'chat.tools.genericFailure';
  return (
    <ToolLayout
      {...props}
      renderer={presentation ? 'plugin' : 'fallback'}
      icon={
        iconUrl && failedIcon !== iconUrl ? (
          <img src={iconUrl} alt="" onError={() => setFailedIcon(iconUrl)} />
        ) : (
          <ScrapbookIcon fallback={Wrench} name="tools" />
        )
      }
      kindLabel={presentation?.pluginName ?? t('chat.tools.tool')}
      primaryText={primaryText}
      secondaryText={
        props.view.pluginDecision === 'approved'
          ? t('chat.tools.allowedOnce')
          : props.view.pluginDecision === 'denied'
            ? t('chat.tools.declinedOnce')
            : undefined
      }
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
            errorText={errorKey ? t(errorKey) : undefined}
          />
        </>
      )}
    />
  );
}
