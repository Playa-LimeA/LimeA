import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Sticker } from 'lucide-react';
import { RadioGroup } from 'radix-ui';
import { APP_ICONS, type AppIcon } from '../../../../shared/contracts/appearance';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useAppearanceSettings } from '../../theme/appearance-settings-context';
import { appIconUrl } from '../../theme/app-icon';

export function AppIconPicker() {
  const { t } = useTranslation('shell');
  const { settings, update } = useAppearanceSettings();
  const title = useId();
  const hint = useId();
  return (
    <>
      <h2 className="settings-preference-heading" id={title}>
        <ScrapbookIcon name="characters" fallback={Sticker} />
        {t('settings.appIconTitle')}
      </h2>
      <div className="settings-preference-group settings-app-icons">
        <RadioGroup.Root
          aria-labelledby={title}
          aria-describedby={hint}
          className="settings-app-icon-grid"
          disabled={!settings}
          value={settings?.appIcon ?? ''}
          onValueChange={(appIcon: AppIcon) => update((current) => ({ ...current, appIcon }))}
        >
          {APP_ICONS.map((id) => (
            <RadioGroup.Item key={id} value={id} className="settings-app-icon">
              <img alt="" draggable={false} src={appIconUrl(id)} />
              {id === 'default' ? t('settings.appIconDefault') : id}
              <RadioGroup.Indicator className="settings-app-icon-check">
                <Check aria-hidden="true" strokeWidth={3} />
              </RadioGroup.Indicator>
            </RadioGroup.Item>
          ))}
        </RadioGroup.Root>
        <p className="command-setting-note" id={hint}>
          {t('settings.appIconDescription')}
        </p>
      </div>
    </>
  );
}
