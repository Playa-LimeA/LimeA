import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Palette } from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { ACCENT_COLORS, type AccentColorId } from '../../../../shared/contracts/appearance';
import { applyAccentColor } from '../../theme/accent-color';

export function AppearanceSettingsPage({
  services,
}: {
  services: Pick<DesktopApi, 'getAppearanceSettings' | 'saveAppearanceSettings'>;
}) {
  const { t } = useTranslation('shell');
  const [accentColorId, setAccentColorId] = useState<AccentColorId | null>(null);
  const [message, setMessage] = useState('');
  // 保存失败时把界面回滚到切换前的颜色，避免预览与持久化状态不一致。
  const previousIdRef = useRef<AccentColorId | null>(null);
  useEffect(() => {
    let current = true;
    void services
      .getAppearanceSettings()
      .then((settings) => {
        if (current) setAccentColorId(settings.accentColorId);
      })
      .catch(() => {
        if (current) setMessage(t('settings.appearanceReadFailed'));
      });
    return () => {
      current = false;
    };
  }, [services, t]);
  async function select(id: AccentColorId) {
    if (accentColorId) previousIdRef.current = accentColorId;
    setAccentColorId(id);
    setMessage('');
    applyAccentColor(id);
    try {
      const saved = await services.saveAppearanceSettings({ accentColorId: id });
      setAccentColorId(saved.accentColorId);
    } catch {
      const previous = previousIdRef.current;
      if (previous) {
        setAccentColorId(previous);
        applyAccentColor(previous);
      }
      setMessage(t('settings.accentColorSaveFailed'));
    }
  }
  return (
    <section className="settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t('settings.appearance')}</h1>
        </header>
        <h2 className="settings-preference-heading">
          <Palette aria-hidden="true" className="size-icon-md" />
          {t('settings.accentColorSection')}
        </h2>
        <div className="settings-preference-group">
          <div className="command-setting-row">
            <div>
              <h3 id="accent-color-title">{t('settings.accentColorTitle')}</h3>
              <p id="accent-color-description">{t('settings.accentColorDescription')}</p>
            </div>
            <div
              className="settings-accent-colors"
              role="radiogroup"
              aria-labelledby="accent-color-title"
              aria-describedby="accent-color-description"
            >
              {ACCENT_COLORS.map((color) => (
                <button
                  key={color.id}
                  type="button"
                  role="radio"
                  aria-checked={accentColorId === color.id}
                  className="settings-accent-swatch"
                  data-selected={accentColorId === color.id ? 'true' : undefined}
                  style={{ '--swatch-color': color.primary } as CSSProperties}
                  title={t(`settings.accentColor_${color.id}`)}
                  onClick={() => void select(color.id)}
                />
              ))}
            </div>
          </div>
        </div>
        <p role="status" className="command-setting-note">
          {message}
        </p>
      </div>
    </section>
  );
}
