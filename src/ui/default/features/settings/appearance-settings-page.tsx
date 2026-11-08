import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { HexColorPicker } from 'react-colorful';
import { Palette, Type } from 'lucide-react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import {
  ACCENT_COLORS,
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_LIGHT_THEME_COLORS,
  resolveThemeColors,
  MARKDOWN_TYPOGRAPHY_LIMITS,
  type AccentColorId,
  type AppearanceSettings,
  type ColorScheme,
  type MarkdownTypography,
} from '../../../../shared/contracts/appearance';
import { applyAccentColor } from '../../theme/accent-color';
import { applyMarkdownTypography } from '../../theme/markdown-typography';
import { applyThemeColors } from '../../theme/theme-colors';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover';
import { Slider } from '../../components/ui/slider';
import { Select } from '../../components/ui/select';

type TypographyFieldKey = keyof MarkdownTypography;
type ThemeColorKey = 'shellCanvasColor' | 'backgroundColor' | 'panelColor';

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

const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;

function ColorSettingRow({
  description,
  onChange,
  onCommit,
  onReset,
  selected = false,
  title,
  value,
}: {
  description: string;
  onChange: (value: string) => void;
  onCommit: () => void;
  onReset: () => void;
  selected?: boolean;
  title: string;
  value: string;
}) {
  const { t } = useTranslation('shell');
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    setDraft(value);
  }, [value]);

  return (
    <div className="command-setting-row">
      <div>
        <h3>{title}</h3>
        <p>{description}</p>
      </div>
      <Popover
        onOpenChange={(open) => {
          if (!open) {
            setDraft(value);
            onCommit();
          }
        }}
      >
        <PopoverTrigger asChild>
          <button
            aria-label={title}
            aria-pressed={selected}
            className="settings-color-trigger"
            data-selected={selected ? 'true' : undefined}
            type="button"
          >
            <span
              aria-hidden="true"
              className="settings-color-chip"
              style={{ background: value }}
            />
            <span className="settings-color-hex">{value}</span>
          </button>
        </PopoverTrigger>
        <PopoverContent className="settings-color-popover">
          <HexColorPicker color={value} onChange={onChange} />
          <div className="settings-color-input-row">
            <Input
              aria-label={title}
              className="settings-color-input"
              maxLength={7}
              value={draft}
              onChange={(event) => {
                const next = event.target.value;
                setDraft(next);
                if (HEX_COLOR_PATTERN.test(next)) onChange(next.toLowerCase());
              }}
            />
            <Button
              onClick={() => {
                setDraft(value);
                onReset();
              }}
              size="sm"
              type="button"
              variant="ghost"
            >
              {t('settings.colorReset')}
            </Button>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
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
  const savedRequestRef = useRef(0);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestRef = useRef(0);
  const pendingSave = useRef<{ settings: AppearanceSettings; requestId: number } | null>(null);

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
    applyAccentColor(settingsToApply);
    applyThemeColors(settingsToApply);
    applyMarkdownTypography(settingsToApply.markdownTypography);
  }

  async function persist(next: AppearanceSettings, requestId: number) {
    try {
      const saved = await services.saveAppearanceSettings(next);
      if (requestId >= savedRequestRef.current) {
        savedRef.current = saved;
        savedRequestRef.current = requestId;
      }
      if (requestId !== requestRef.current) return;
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
    const requestId = ++requestRef.current;
    pendingSave.current = { settings: next, requestId };
    setMessage('');
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null;
      pendingSave.current = null;
      void persist(next, requestId);
    }, 400);
  }

  function flushSave() {
    if (!pendingSave.current) return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    const pending = pendingSave.current;
    pendingSave.current = null;
    void persist(pending.settings, pending.requestId);
  }

  function saveImmediately(next: AppearanceSettings) {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = null;
    pendingSave.current = null;
    setMessage('');
    void persist(next, ++requestRef.current);
  }

  function selectAccentColor(id: AccentColorId) {
    if (!settings) return;
    const next = { ...settings, accentColorId: id };
    setSettings(next);
    applyAccentColor(next);
    saveImmediately(next);
  }

  function changeCustomAccentColor(value: string) {
    if (!settings) return;
    const next = { ...settings, accentColorId: 'custom' as const, customAccentColor: value };
    setSettings(next);
    applyAccentColor(next);
    scheduleSave(next);
  }

  function resetCustomAccentColor() {
    if (!settings) return;
    const next = {
      ...settings,
      accentColorId: DEFAULT_APPEARANCE_SETTINGS.accentColorId,
      customAccentColor: DEFAULT_APPEARANCE_SETTINGS.customAccentColor,
    };
    setSettings(next);
    applyAccentColor(next);
    saveImmediately(next);
  }

  function changeThemeColor(key: ThemeColorKey, value: string) {
    if (!settings) return;
    const next =
      settings.colorScheme === 'light'
        ? { ...settings, lightThemeColors: { ...settings.lightThemeColors, [key]: value } }
        : { ...settings, [key]: value };
    setSettings(next);
    applyThemeColors(next);
    scheduleSave(next);
  }

  function resetThemeColor(key: ThemeColorKey) {
    if (!settings) return;
    const next =
      settings.colorScheme === 'light'
        ? {
            ...settings,
            lightThemeColors: {
              ...settings.lightThemeColors,
              [key]: DEFAULT_LIGHT_THEME_COLORS[key],
            },
          }
        : { ...settings, [key]: DEFAULT_APPEARANCE_SETTINGS[key] };
    setSettings(next);
    applyThemeColors(next);
    saveImmediately(next);
  }

  function selectColorScheme(colorScheme: ColorScheme) {
    if (!settings) return;
    const next = { ...settings, colorScheme };
    setSettings(next);
    applyThemeColors(next);
    saveImmediately(next);
  }

  function changeTypography(patch: Partial<MarkdownTypography>) {
    if (!settings) return;
    const next = { ...settings, markdownTypography: { ...settings.markdownTypography, ...patch } };
    setSettings(next);
    applyMarkdownTypography(next.markdownTypography);
    scheduleSave(next);
  }

  function resetAppearance() {
    if (!settings) return;
    const next = {
      ...DEFAULT_APPEARANCE_SETTINGS,
      markdownTypography: { ...DEFAULT_APPEARANCE_SETTINGS.markdownTypography },
    };
    setSettings(next);
    apply(next);
    saveImmediately(next);
  }

  const themeColors = resolveThemeColors(settings ?? DEFAULT_APPEARANCE_SETTINGS);

  return (
    <section className="settings-page">
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1>{t('settings.appearance')}</h1>
          <p className="mt-2 text-ui-sm leading-relaxed text-muted-foreground">
            {t('settings.appearanceDescription')}
          </p>
        </header>
        <h2 className="settings-preference-heading">
          <Palette aria-hidden="true" />
          {t('settings.accentColorSection')}
        </h2>
        <div className="settings-preference-group settings-appearance-colors">
          <div className="command-setting-row">
            <div>
              <h3 id="color-scheme-title">{t('settings.colorSchemeTitle')}</h3>
              <p id="color-scheme-description">{t('settings.colorSchemeDescription')}</p>
            </div>
            <div className="command-setting-control">
              <Select<ColorScheme>
                aria-labelledby="color-scheme-title"
                aria-describedby="color-scheme-description"
                disabled={!settings}
                value={settings?.colorScheme ?? 'dark'}
                onValueChange={selectColorScheme}
                options={[
                  { value: 'dark', label: t('settings.colorSchemeDark') },
                  { value: 'light', label: t('settings.colorSchemeLight') },
                ]}
              />
            </div>
          </div>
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
          <ColorSettingRow
            description={t('settings.customAccentDescription')}
            onChange={changeCustomAccentColor}
            onCommit={flushSave}
            onReset={resetCustomAccentColor}
            selected={settings?.accentColorId === 'custom'}
            title={t('settings.customAccentTitle')}
            value={settings?.customAccentColor ?? DEFAULT_APPEARANCE_SETTINGS.customAccentColor}
          />
          <ColorSettingRow
            description={t('settings.shellCanvasColorDescription')}
            onChange={(value) => changeThemeColor('shellCanvasColor', value)}
            onCommit={flushSave}
            onReset={() => resetThemeColor('shellCanvasColor')}
            title={t('settings.shellCanvasColorTitle')}
            value={themeColors.shellCanvasColor}
          />
          <ColorSettingRow
            description={t('settings.backgroundColorDescription')}
            onChange={(value) => changeThemeColor('backgroundColor', value)}
            onCommit={flushSave}
            onReset={() => resetThemeColor('backgroundColor')}
            title={t('settings.backgroundColorTitle')}
            value={themeColors.backgroundColor}
          />
          <ColorSettingRow
            description={t('settings.panelColorDescription')}
            onChange={(value) => changeThemeColor('panelColor', value)}
            onCommit={flushSave}
            onReset={() => resetThemeColor('panelColor')}
            title={t('settings.panelColorTitle')}
            value={themeColors.panelColor}
          />
        </div>

        <h2 className="settings-preference-heading">
          <Type aria-hidden="true" />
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
                          onValueCommit={flushSave}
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
              <Button onClick={resetAppearance} size="sm" type="button" variant="outline">
                {t('settings.appearanceReset')}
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
