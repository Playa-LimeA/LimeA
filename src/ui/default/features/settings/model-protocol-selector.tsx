import { useTranslation } from 'react-i18next';
import type { ModelApiProtocol } from '../../../../shared/contracts/chat';
import { ModelVendorIcon } from '../../components/model-vendor-icon';
import { Button } from '../../components/ui/button';

const protocols: { value: ModelApiProtocol; label: string; name: string; vendorId: string }[] = [
  {
    value: 'chat-completions',
    label: 'chat/completions',
    name: 'Chat Completions',
    vendorId: 'openai',
  },
  { value: 'anthropic', label: 'anthropic', name: 'Anthropic', vendorId: 'anthropic' },
  { value: 'responses', label: 'responses', name: 'Responses', vendorId: 'openai' },
];

export function ModelProtocolSelector({
  value,
  onChange,
}: {
  value: ModelApiProtocol;
  onChange: (value: ModelApiProtocol) => void;
}) {
  const { t } = useTranslation('shell');
  return (
    <div aria-label={t('settings.apiProtocol')} className="settings-protocol-options" role="group">
      {protocols.map((protocol) => (
        <Button
          aria-label={protocol.name}
          aria-pressed={value === protocol.value}
          className="settings-protocol-option"
          data-protocol={protocol.value}
          key={protocol.value}
          onClick={() => onChange(protocol.value)}
          type="button"
          variant="ghost"
        >
          <ModelVendorIcon size="var(--ui-icon-md)" vendorId={protocol.vendorId} />
          <span>{protocol.label}</span>
        </Button>
      ))}
    </div>
  );
}
