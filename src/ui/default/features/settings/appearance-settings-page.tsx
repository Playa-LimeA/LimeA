import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { Palette, Type } from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import {
  ACCENT_COLORS,
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_MARKDOWN_TYPOGRAPHY,
  MARKDOWN_TYPOGRAPHY_LIMITS,
  type AccentColorId,
  type AppearanceSettings,
  type MarkdownTypography,
} from '../../../../shared/contracts/appearance';
import { applyAccentColor } from '../../theme/accent-color';
import { applyMarkdownTypography } from '../../theme/markdown-typography';
import { Button } from '../../components/ui/button';
import { Slider } from '../../components/ui/slider';

type TypographyFieldKey = keyof MarkdownTypography;

const TYPOGRAPHY_GROUPS = [
  {
    id: 'body',
    title: 'settings.markdownGroupBody',
    fields: [
      {
        key: 'fontSize',
        label: 'settings.markdownFontSize',
        hint: 'settings.markdownFontSizeHint',
        unit: 'px',
      },
      {
        key: 'lineHeight',
        label: 'settings.markdownLineHeight',
        hint: 'settings.markdownLineHeightHint',
        unit: '',
      },
      {
        key: 'letterSpacing',
        label: 'settings.markdownLetterSpacing',
        hint: 'settings.markdownLetterSpacingHint',
        unit: 'em',
      },
      {
        key: 'strongWeight',
        label: 'settings.markdownStrongWeight',
        hint: 'settings.markdownStrongWeightHint',
        unit: '',
      },
    ],
  },
  {
    id: 'paragraph',
    title: 'settings.markdownGroupParagraph',
    fields: [
      {
        key: 'blockSpace',
        label: 'settings.markdownBlockSpace',
        hint: 'settings.markdownBlockSpaceHint',
        unit: 'px',
      },
    ],
  },
  {
    id: 'heading',
    title: 'settings.markdownGroupHeading',
    fields: [
      {
        key: 'heading1Size',
        label: 'settings.markdownHeading1',
        hint: 'settings.markdownHeading1Hint',
        unit: 'px',
      },
      {
        key: 'heading2Size',
        label: 'settings.markdownHeading2',
        hint: 'settings.markdownHeading2Hint',
        unit: 'px',
      },
      {
        key: 'heading3Size',
        label: 'settings.markdownHeading3',
        hint: 'settings.markdownHeading3Hint',
        unit: 'px',
      },
      {
        key: 'headingSpaceBefore',
        label: 'settings.markdownHeadingBefore',
        hint: 'settings.markdownHeadingBeforeHint',
        unit: 'px',
      },
      {
        key: 'headingSpaceAfter',
        label: 'settings.markdownHeadingAfter',
        hint: 'settings.markdownHeadingAfterHint',
        unit: 'px',
      },
    ],
  },
] as const satisfies ReadonlyArray<{
  id: string;
  title: string;
  fields: ReadonlyArray<{ key: TypographyFieldKey; label: string; hint: string; unit: string }>;
}>;

function formatFieldValue(value: number): string {
  return String(Number(value.toFixed(3)));
}

export function AppearanceSettingsPage({
  services,
}: {
  services: Pick<DesktopApi, 'getAppearanceSettings' | 'saveAppearanceSettings'>;
}) {
  const { t } = useTranslation('shell');
  const [settings, setSettings] = useState<AppearanceSettings | null>(null);
  const [message, setMessage] = useState('');
  const savedRef = useRef<AppearanceSettings | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestRef = useRef(0);

  useEffect(() => {
    let current = true;
    void services
      .getAppearanceSettings()
      .then((loaded) => {
        if (!current) return;
        savedRef.current = loaded;
        setSettings(loaded);
      })
      .catch(() => {
        if (current) setMessage(t('settings.appearanceReadFailed'));
      });
    return () => {
      current = false;
      if (saveTimer.current) clearTimeout(saveTimer.current);
    };
  }, [services, t]);

  function apply(settingsToApply: AppearanceSettings) {
    applyAccentColor(settingsToApply.accentColorId);
    applyMarkdownTypography(settingsToApply.markdownTypography);
  }

  async function persist(next: AppearanceSettings) {
    const requestId = ++requestRef.current;
    setMessage('');
    try {
      const saved = await services.saveAppearanceSettings(next);
      if (requestId !== requestRef.current) return;
      savedRef.current = saved;
      setSettings(saved);
    } catch {
      if (requestId !== requestRef.current) return;
      const fallback = savedRef.current ?? DEFAULT_APPEARANCE_SETTINGS;
      setSettings(fallback);
      apply(fallback);
      setMessage(t('settings.appearanceSaveFailed'));
    }
  }

  function scheduleSave(next: AppearanceSettings) {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      void persist(next);
    }, 400);
  }

  function selectAccentColor(id: AccentColorId) {
    if (!settings) return;
    const next = { ...settings, accentColorId: id };
    setSettings(next);
    applyAccentColor(id);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    void persist(next);
  }

  function changeTypography(patch: Partial<MarkdownTypography>) {
    if (!settings) return;
    const next = { ...settings, markdownTypography: { ...settings.markdownTypography, ...patch } };
    setSettings(next);
    applyMarkdownTypography(next.markdownTypography);
    scheduleSave(next);
  }

  function resetTypography() {
    if (!settings) return;
    const next = { ...settings, markdownTypography: { ...DEFAULT_MARKDOWN_TYPOGRAPHY } };
    setSettings(next);
    applyMarkdownTypography(next.markdownTypography);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    void persist(next);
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
                  aria-checked={settings?.accentColorId === color.id}
                  className="settings-accent-swatch"
                  data-selected={settings?.accentColorId === color.id ? 'true' : undefined}
                  style={{ '--swatch-color': color.primary } as CSSProperties}
                  title={t(`settings.accentColor_${color.id}`)}
                  onClick={() => selectAccentColor(color.id)}
                />
              ))}
            </div>
          </div>
        </div>

        <h2 className="settings-preference-heading">
          <Type aria-hidden="true" className="size-icon-md" />
          {t('settings.markdownSection')}
        </h2>
        <p className="settings-preference-note">{t('settings.markdownDescription')}</p>
        {settings ? (
          <>
            <div className="settings-type-groups">
              {TYPOGRAPHY_GROUPS.map((group) => (
                <section className="settings-type-group" key={group.id}>
                  <h3 className="settings-type-group-title">{t(group.title)}</h3>
                  {group.fields.map((field) => {
                    const limits = MARKDOWN_TYPOGRAPHY_LIMITS[field.key];
                    const value = settings.markdownTypography[field.key];
                    return (
                      <div className="settings-type-row" key={field.key}>
                        <div className="settings-type-copy">
                          <span className="settings-type-name">{t(field.label)}</span>
                          <span className="settings-type-hint">{t(field.hint)}</span>
                        </div>
                        <Slider
                          aria-label={t(field.label)}
                          className="settings-type-slider"
                          max={limits.max}
                          min={limits.min}
                          onValueChange={(next) => {
                            const nextValue = next[0];
                            if (nextValue === undefined) return;
                            changeTypography({
                              [field.key]: nextValue,
                            } as Partial<MarkdownTypography>);
                          }}
                          step={limits.step}
                          value={[value]}
                        />
                        <output className="settings-type-value">
                          {formatFieldValue(value)}
                          {field.unit}
                        </output>
                      </div>
                    );
                  })}
                </section>
              ))}
              <section className="settings-type-group">
                <h3 className="settings-type-group-title">{t('settings.markdownPreview')}</h3>
                <div className="settings-type-preview chat-assistant-content">
                  <h1>{t('settings.markdownPreviewHeading1')}</h1>
                  <h2>{t('settings.markdownPreviewHeading2')}</h2>
                  <h3>{t('settings.markdownPreviewHeading3')}</h3>
                  <p>{t('settings.markdownPreviewBody1')}</p>
                  <p>{t('settings.markdownPreviewBody2')}</p>
                </div>
              </section>
            </div>
            <div className="settings-type-footer">
              <Button onClick={resetTypography} size="sm" type="button" variant="outline">
                {t('settings.markdownReset')}
              </Button>
            </div>
          </>
        ) : null}
        <p role="status" className="command-setting-note">
          {message}
        </p>
      </div>
    </section>
  );
}
