import { useEffect, useState } from 'react';
import type { CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { HexColorPicker } from 'react-colorful';
import { ListCollapse, Palette, Type } from 'lucide-react';
import {
  ACCENT_COLORS,
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_LIGHT_THEME_COLORS,
  resolveThemeColors,
  MARKDOWN_TYPOGRAPHY_LIMITS,
  type AccentColorId,
  type ColorScheme,
  type MarkdownTypography,
  type ProcessAnimation,
  type ProcessDensity,
} from '../../../../shared/contracts/appearance';
import { useAppearanceSettings } from '../../theme/appearance-settings-context';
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

export function AppearanceSettingsPage() {
  const { t } = useTranslation('shell');
  const { settings, error, update, flushSave, reload } = useAppearanceSettings();
  const message =
    error === 'read'
      ? t('settings.appearanceReadFailed')
      : error === 'save'
        ? t('settings.appearanceSaveFailed')
        : '';

  useEffect(() => () => flushSave(), [flushSave]);

  function selectAccentColor(id: AccentColorId) {
    update((current) => ({ ...current, accentColorId: id }));
  }

  function changeCustomAccentColor(value: string) {
    update((current) => ({ ...current, accentColorId: 'custom', customAccentColor: value }), false);
  }

  function resetCustomAccentColor() {
    update((current) => ({
      ...current,
      accentColorId: DEFAULT_APPEARANCE_SETTINGS.accentColorId,
      customAccentColor: DEFAULT_APPEARANCE_SETTINGS.customAccentColor,
    }));
  }

  function changeThemeColor(key: ThemeColorKey, value: string) {
    update(
      (current) =>
        current.colorScheme === 'light'
          ? { ...current, lightThemeColors: { ...current.lightThemeColors, [key]: value } }
          : { ...current, [key]: value },
      false,
    );
  }

  function resetThemeColor(key: ThemeColorKey) {
    update((current) =>
      current.colorScheme === 'light'
        ? {
            ...current,
            lightThemeColors: {
              ...current.lightThemeColors,
              [key]: DEFAULT_LIGHT_THEME_COLORS[key],
            },
          }
        : { ...current, [key]: DEFAULT_APPEARANCE_SETTINGS[key] },
    );
  }

  function selectColorScheme(colorScheme: ColorScheme) {
    update((current) => ({ ...current, colorScheme }));
  }

  function changeTypography(patch: Partial<MarkdownTypography>) {
    update(
      (current) => ({
        ...current,
        markdownTypography: { ...current.markdownTypography, ...patch },
      }),
      false,
    );
  }

  function resetAppearance() {
    update(() => ({
      ...DEFAULT_APPEARANCE_SETTINGS,
      markdownTypography: { ...DEFAULT_APPEARANCE_SETTINGS.markdownTypography },
    }));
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
          <ListCollapse aria-hidden="true" />
          {t('settings.processDensitySection')}
        </h2>
        <div className="settings-preference-group">
          <div className="command-setting-row">
            <div>
              <h3 id="process-density-title">{t('settings.processDensityTitle')}</h3>
              <p id="process-density-description">{t('settings.processDensityDescription')}</p>
            </div>
            <div className="command-setting-control">
              <Select<ProcessDensity>
                aria-labelledby="process-density-title"
                aria-describedby="process-density-description"
                disabled={!settings}
                value={settings?.processDensity ?? DEFAULT_APPEARANCE_SETTINGS.processDensity}
                onValueChange={(processDensity) =>
                  update((current) => ({ ...current, processDensity }))
                }
                options={[
                  { value: 'compact', label: t('settings.processDensityCompact') },
                  { value: 'detailed', label: t('settings.processDensityDetailed') },
                ]}
              />
            </div>
          </div>
          <div className="command-setting-row">
            <div>
              <h3 id="process-animation-title">{t('settings.processAnimationTitle')}</h3>
              <p id="process-animation-description">{t('settings.processAnimationDescription')}</p>
            </div>
            <div className="command-setting-control">
              <Select<ProcessAnimation>
                aria-labelledby="process-animation-title"
                aria-describedby="process-animation-description"
                disabled={!settings}
                value={settings?.processAnimation ?? DEFAULT_APPEARANCE_SETTINGS.processAnimation}
                onValueChange={(processAnimation) =>
                  update((current) => ({ ...current, processAnimation }))
                }
                options={[
                  { value: 'grid', label: t('settings.processAnimationGrid') },
                  { value: 'mobius', label: t('settings.processAnimationMobius') },
                  { value: 'ring', label: t('settings.processAnimationRing') },
                ]}
              />
            </div>
          </div>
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
                <div className="settings-type-preview chat-assistant-content typeset">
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
        {error === 'read' && (
          <Button onClick={reload} size="sm" type="button" variant="outline">
            {t('settings.appearanceRetry')}
          </Button>
        )}
      </div>
    </section>
  );
}
