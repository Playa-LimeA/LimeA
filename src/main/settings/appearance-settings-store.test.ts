import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAppearanceSettingsStore } from './appearance-settings-store.ts';
import {
  APP_ICONS,
  DEFAULT_APPEARANCE_SETTINGS,
  DEFAULT_MARKDOWN_TYPOGRAPHY,
  resolveThemeColors,
} from '../../shared/contracts/appearance.ts';
import { completeFirstLaunchSchema } from '../../shared/contracts/first-launch.ts';

test('appearance settings fall back to defaults and persist atomically', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-appearance-'));
  const filePath = join(directory, 'settings', 'appearance.json');
  const store = createAppearanceSettingsStore({ filePath });
  try {
    assert.deepEqual(await store.get(), DEFAULT_APPEARANCE_SETTINGS);
    assert.equal((await store.get()).processDensity, 'standard');
    const saved = await store.save({ accentColorId: 'indigo' });
    assert.deepEqual(saved, { ...DEFAULT_APPEARANCE_SETTINGS, accentColorId: 'indigo' });
    assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), saved);
    assert.deepEqual(await store.get(), saved);
  } finally {
    await store.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('files without a process density use standard and existing choices are retained', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-appearance-'));
  const filePath = join(directory, 'appearance.json');
  const store = createAppearanceSettingsStore({ filePath });
  try {
    await writeFile(filePath, JSON.stringify({ accentColorId: 'lime' }));
    assert.equal((await store.get()).processDensity, 'standard');
    for (const processDensity of ['compact', 'detailed']) {
      await writeFile(filePath, JSON.stringify({ accentColorId: 'lime', processDensity }));
      assert.equal((await store.get()).processDensity, processDensity);
    }
  } finally {
    await store.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('新旧外观默认使用 DeepSeek，图标随外观保留且只允许内置选项', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-icons-'));
  const filePath = join(directory, 'appearance.json');
  const store = createAppearanceSettingsStore({ filePath });
  try {
    assert.equal((await store.get()).appIcon, 'DeepSeek');
    await writeFile(filePath, JSON.stringify({ accentColorId: 'rose' }));
    const old = await store.get();
    assert.equal(old.appIcon, 'DeepSeek');
    const legacy = JSON.stringify({ accentColorId: 'rose', appIcon: 'default' });
    await writeFile(filePath, legacy);
    assert.deepEqual(await store.get(), old);
    assert.equal(await readFile(filePath, 'utf8'), legacy);
    await store.patch({ processDensity: 'compact' });
    assert.equal(JSON.parse(await readFile(filePath, 'utf8')).appIcon, 'DeepSeek');
    for (const id of APP_ICONS) {
      await store.save({ ...old, appIcon: id });
      assert.equal((await store.get()).appIcon, id);
    }
    await store.save({ ...old, appIcon: 'GPT' });
    await store.patch({ processDensity: 'compact' });
    await assert.rejects(store.save({ ...old, appIcon: '../other.png' }), {
      code: 'invalid-appearance-settings',
    });
    assert.deepEqual(await store.get(), { ...old, appIcon: 'GPT', processDensity: 'compact' });
  } finally {
    await store.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('appearance settings reject unknown colors and corrupt files', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-appearance-'));
  const filePath = join(directory, 'appearance.json');
  const store = createAppearanceSettingsStore({ filePath });
  try {
    await assert.rejects(store.save({ accentColorId: 'nope' }), {
      code: 'invalid-appearance-settings',
    });
    await assert.rejects(store.save({ accentColorId: 'lime', colorScheme: 'sepia' }), {
      code: 'invalid-appearance-settings',
    });
    await assert.rejects(store.save({ accentColorId: 'lime', processAnimation: 'unknown' }), {
      code: 'invalid-appearance-settings',
    });
    await assert.rejects(
      store.save({ accentColorId: 'lime', lightThemeColors: { panelColor: 'white' } }),
      {
        code: 'invalid-appearance-settings',
      },
    );
    await assert.rejects(store.save({ accentColorId: 'lime', extra: true }), {
      code: 'invalid-appearance-settings',
    });
    await writeFile(filePath, '{broken', 'utf8');
    await assert.rejects(store.get(), { code: 'appearance-corrupt' });
  } finally {
    await store.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('legacy appearance defaults to the grid and a selected animation survives reopening', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-appearance-'));
  const filePath = join(directory, 'appearance.json');
  const store = createAppearanceSettingsStore({ filePath });
  const reopened = createAppearanceSettingsStore({ filePath });
  try {
    await writeFile(
      filePath,
      JSON.stringify({ accentColorId: 'lime', processDensity: 'detailed' }),
    );
    const legacy = await store.get();
    assert.equal(legacy.processAnimation, 'grid');
    await store.save({ ...legacy, processAnimation: 'mobius' });
    assert.deepEqual(await reopened.get(), { ...legacy, processAnimation: 'mobius' });
  } finally {
    await store.dispose();
    await reopened.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('legacy dark backgrounds survive light theme changes and restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-appearance-'));
  const filePath = join(directory, 'appearance.json');
  const store = createAppearanceSettingsStore({ filePath });
  try {
    await writeFile(filePath, JSON.stringify({ accentColorId: 'lime', panelColor: '#20304a' }));
    const legacy = await store.get();
    assert.equal(legacy.colorScheme, 'dark');
    assert.equal(legacy.panelColor, '#20304a');
    assert.equal(legacy.lightThemeColors.panelColor, '#f6f7f9');
    const saved = await store.save({
      ...legacy,
      colorScheme: 'light',
      lightThemeColors: { ...legacy.lightThemeColors, panelColor: '#f0f4ff' },
    });
    const restarted = createAppearanceSettingsStore({ filePath });
    assert.deepEqual(await restarted.get(), saved);
    assert.equal((await restarted.get()).panelColor, '#20304a');
    await restarted.dispose();
  } finally {
    await store.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('手账主题重启与首次引导更新保留两套自定义底色和原重点色', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-appearance-'));
  const filePath = join(directory, 'appearance.json');
  const store = createAppearanceSettingsStore({ filePath });
  const reopened = createAppearanceSettingsStore({ filePath });
  try {
    const saved = await store.save({
      ...DEFAULT_APPEARANCE_SETTINGS,
      colorScheme: 'scrapbook',
      accentColorId: 'custom',
      customAccentColor: '#e8ff08',
      shellCanvasColor: '#004488',
      lightThemeColors: { shellCanvasColor: '#ffedee' },
    });
    assert.deepEqual(await reopened.get(), saved);
    const patched = await reopened.patch({ processAnimation: 'ring' });
    assert.deepEqual(patched, { ...saved, processAnimation: 'ring' });
    assert.equal(resolveThemeColors(patched).shellCanvasColor, '#fffcf6');
    assert.equal(
      resolveThemeColors({ ...patched, colorScheme: 'dark' }).shellCanvasColor,
      '#004488',
    );
    assert.equal(
      resolveThemeColors({ ...patched, colorScheme: 'light' }).shellCanvasColor,
      '#ffedee',
    );
  } finally {
    await store.dispose();
    await reopened.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('markdown typography defaults fill legacy files and round-trip custom values', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-appearance-'));
  const filePath = join(directory, 'appearance.json');
  const store = createAppearanceSettingsStore({ filePath });
  try {
    await writeFile(filePath, JSON.stringify({ accentColorId: 'rose' }), 'utf8');
    assert.deepEqual(await store.get(), {
      ...DEFAULT_APPEARANCE_SETTINGS,
      accentColorId: 'rose',
    });

    const custom = {
      ...DEFAULT_MARKDOWN_TYPOGRAPHY,
      fontSize: 16,
      lineHeight: 1.9,
      letterSpacing: 0.05,
      heading1Size: 22,
      strongWeight: 600,
    };
    const saved = await store.save({ accentColorId: 'rose', markdownTypography: custom });
    assert.deepEqual(saved.markdownTypography, custom);
    assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), saved);
    assert.deepEqual((await store.get()).markdownTypography, custom);
  } finally {
    await store.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('theme colors validate hex values and round-trip', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-appearance-'));
  const filePath = join(directory, 'appearance.json');
  const store = createAppearanceSettingsStore({ filePath });
  try {
    await assert.rejects(store.save({ accentColorId: 'lime', shellCanvasColor: 'red' }), {
      code: 'invalid-appearance-settings',
    });
    await assert.rejects(store.save({ accentColorId: 'lime', backgroundColor: '#12345' }), {
      code: 'invalid-appearance-settings',
    });
    await assert.rejects(store.save({ accentColorId: 'lime', panelColor: 'transparent' }), {
      code: 'invalid-appearance-settings',
    });
    const saved = await store.save({
      accentColorId: 'lime',
      shellCanvasColor: '#101010',
      backgroundColor: '#f5f5f5',
      panelColor: '#20304a',
    });
    assert.equal(saved.shellCanvasColor, '#101010');
    assert.equal(saved.backgroundColor, '#f5f5f5');
    assert.equal(saved.panelColor, '#20304a');
    assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), saved);
    assert.deepEqual(await store.get(), saved);
  } finally {
    await store.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('custom accent color validates and round-trips', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-appearance-'));
  const filePath = join(directory, 'appearance.json');
  const store = createAppearanceSettingsStore({ filePath });
  try {
    await assert.rejects(store.save({ accentColorId: 'custom', customAccentColor: 'pink' }), {
      code: 'invalid-appearance-settings',
    });
    const saved = await store.save({ accentColorId: 'custom', customAccentColor: '#ff8800' });
    assert.equal(saved.accentColorId, 'custom');
    assert.equal(saved.customAccentColor, '#ff8800');
    assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), saved);
  } finally {
    await store.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test('first-launch appearance patch saves a preset and preserves other theme settings', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-appearance-'));
  const filePath = join(directory, 'appearance.json');
  const store = createAppearanceSettingsStore({ filePath });
  t.after(async () => {
    await store.dispose();
    await rm(directory, { recursive: true, force: true });
  });

  const before = await store.save({
    accentColorId: 'custom',
    customAccentColor: '#ff8800',
    colorScheme: 'light',
  });
  assert.equal(
    completeFirstLaunchSchema.safeParse({ appearance: { accentColorId: 'custom' } }).success,
    false,
  );
  assert.equal(
    completeFirstLaunchSchema.safeParse({ appearance: { accentColorId: 'unknown' } }).success,
    false,
  );
  assert.deepEqual(await store.patch({}), before);

  const { appearance } = completeFirstLaunchSchema.parse({ appearance: { accentColorId: 'rose' } });
  assert.ok(appearance);
  const expected = { ...before, accentColorId: 'rose' };
  assert.deepEqual(await store.patch(appearance), expected);
  assert.deepEqual(JSON.parse(await readFile(filePath, 'utf8')), expected);
});

test('markdown typography rejects out-of-range and unknown fields', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-appearance-'));
  const filePath = join(directory, 'appearance.json');
  const store = createAppearanceSettingsStore({ filePath });
  try {
    await assert.rejects(
      store.save({
        accentColorId: 'lime',
        markdownTypography: { ...DEFAULT_MARKDOWN_TYPOGRAPHY, fontSize: 40 },
      }),
      { code: 'invalid-appearance-settings' },
    );
    await assert.rejects(
      store.save({
        accentColorId: 'lime',
        markdownTypography: { ...DEFAULT_MARKDOWN_TYPOGRAPHY, strongWeight: 550 },
      }),
      { code: 'invalid-appearance-settings' },
    );
    await assert.rejects(
      store.save({
        accentColorId: 'lime',
        markdownTypography: { ...DEFAULT_MARKDOWN_TYPOGRAPHY, unknownField: 1 },
      }),
      { code: 'invalid-appearance-settings' },
    );
  } finally {
    await store.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});
