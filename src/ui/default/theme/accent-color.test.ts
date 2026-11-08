import assert from 'node:assert/strict';
import test from 'node:test';
import { applyAccentColor, resolveAccentPalette } from './accent-color.ts';

test('custom accent derives a readable foreground and a lighter ring', () => {
  const light = resolveAccentPalette({ accentColorId: 'custom', customAccentColor: '#fff8e0' });
  assert.equal(light.primary, '#fff8e0');
  assert.equal(light.foreground, '#141414');

  const dark = resolveAccentPalette({ accentColorId: 'custom', customAccentColor: '#1b2a4a' });
  assert.equal(dark.foreground, '#ffffff');

  const midLight = resolveAccentPalette({ accentColorId: 'custom', customAccentColor: '#4fb3e8' });
  assert.equal(midLight.foreground, '#141414');

  const black = resolveAccentPalette({ accentColorId: 'custom', customAccentColor: '#000000' });
  assert.equal(black.ring, '#525252');
});

test('preset accents keep their hand-written triple', () => {
  const lime = resolveAccentPalette({ accentColorId: 'lime', customAccentColor: '#000000' });
  assert.deepEqual(lime, {
    id: 'lime',
    primary: '#adeb78',
    foreground: '#1c2b12',
    ring: '#c9f59d',
  });
});

test('applyAccentColor writes custom triple and clears the default', () => {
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
    applyAccentColor({ accentColorId: 'custom', customAccentColor: '#1b2a4a' });
    assert.equal(properties.get('--primary'), '#1b2a4a');
    assert.equal(properties.get('--primary-foreground'), '#ffffff');
    assert.ok(properties.has('--ui-accent-ring'));
    assert.match(properties.get('--ui-reasoning-peak')!, /^oklch\(from var\(--ui-reasoning-fill\)/);
    assert.equal(properties.get('--ui-reasoning-mark'), '#ffffff');

    applyAccentColor({ accentColorId: 'azure', customAccentColor: '#1b2a4a' });
    assert.equal(properties.get('--primary'), '#4fb3e8');
    assert.equal(properties.get('--ui-reasoning-peak'), '#8d80ea');

    applyAccentColor({ accentColorId: 'custom', customAccentColor: '#ffffff' });
    assert.equal(properties.get('--ui-reasoning-mark'), '#ffffff');
    assert.match(properties.get('--ui-reasoning-peak')!, /^oklch\(/, '切回自定义色不沿用预设终点');

    applyAccentColor({ accentColorId: 'custom', customAccentColor: '#68ca80' });
    assert.equal(properties.get('--ui-reasoning-mark'), '#ffffff');

    applyAccentColor({ accentColorId: 'lime', customAccentColor: '#1b2a4a' });
    assert.equal(properties.size, 0);
  } finally {
    Reflect.deleteProperty(globalThis, 'document');
  }
});
