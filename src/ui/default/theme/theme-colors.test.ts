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
      shellCanvasColor: '#101010',
      backgroundColor: '#F5F5F5',
      panelColor: '#20304A',
    });
    assert.equal(properties.get('--ui-theme-shell-canvas'), '#101010');
    assert.equal(properties.get('--ui-theme-background'), '#f5f5f5');
    assert.equal(properties.get('--ui-theme-panel'), '#20304a');

    applyThemeColors(DEFAULT_APPEARANCE_SETTINGS);
    assert.equal(properties.size, 0);
  } finally {
    Reflect.deleteProperty(globalThis, 'document');
  }
});
