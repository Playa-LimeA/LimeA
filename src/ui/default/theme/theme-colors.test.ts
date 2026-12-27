import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_APPEARANCE_SETTINGS } from '../../../shared/contracts/appearance.ts';
import { applyThemeColors } from './theme-colors.ts';

test('theme colors write ui-theme variables and clear defaults', () => {
  const properties = new Map<string, string>();
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      documentElement: {
        dataset: {},
        style: {
          removeProperty: (name: string) => {
            properties.delete(name);
          },
          setProperty: (name: string, value: string) => {
            properties.set(name, value);
          },
        },
      },
    },
  });
  try {
    applyThemeColors({
      ...DEFAULT_APPEARANCE_SETTINGS,
      shellCanvasColor: '#101010',
      backgroundColor: '#F5F5F5',
      panelColor: '#20304A',
    });
    assert.equal(properties.get('--ui-theme-shell-canvas'), '#101010');
    assert.equal(properties.get('--ui-theme-background'), '#f5f5f5');
    assert.equal(properties.get('--ui-theme-panel'), '#20304a');

    applyThemeColors(DEFAULT_APPEARANCE_SETTINGS);
    assert.equal(properties.size, 0);
    assert.equal(document.documentElement.dataset.theme, 'dark');
    applyThemeColors({ ...DEFAULT_APPEARANCE_SETTINGS, colorScheme: 'light' });
    assert.equal(document.documentElement.dataset.theme, 'light');
    assert.equal(properties.size, 0, '浅色默认值清除深色自定义覆盖');
    applyThemeColors({
      ...DEFAULT_APPEARANCE_SETTINGS,
      colorScheme: 'light',
      lightThemeColors: {
        shellCanvasColor: '#ABCDEF',
        backgroundColor: '#fafafa',
        panelColor: '#f0f0f0',
      },
    });
    assert.equal(properties.get('--ui-theme-shell-canvas'), '#abcdef');
    assert.equal(properties.get('--ui-theme-background'), '#fafafa');
    assert.equal(properties.get('--ui-theme-panel'), '#f0f0f0');
    applyThemeColors({
      ...DEFAULT_APPEARANCE_SETTINGS,
      colorScheme: 'scrapbook',
      panelColor: '#001122',
      lightThemeColors: {
        shellCanvasColor: '#123456',
        backgroundColor: '#234567',
        panelColor: '#345678',
      },
    });
    assert.equal(document.documentElement.dataset.theme, 'light');
    assert.equal(document.documentElement.dataset.scrapbook, 'true');
    assert.equal(properties.get('--ui-theme-shell-canvas'), '#fffcf6');
    assert.equal(properties.get('--ui-theme-background'), '#fffcf6');
    assert.equal(properties.get('--ui-theme-panel'), '#fffefb');
    applyThemeColors({ ...DEFAULT_APPEARANCE_SETTINGS, colorScheme: 'light' });
    assert.equal(document.documentElement.dataset.scrapbook, undefined);
    assert.equal(properties.size, 0, '切回浅色清除手账纸面覆盖');
    applyThemeColors(DEFAULT_APPEARANCE_SETTINGS);
    assert.equal(properties.size, 0, '切回深色不残留浅色覆盖');
  } finally {
    Reflect.deleteProperty(globalThis, 'document');
  }
});
