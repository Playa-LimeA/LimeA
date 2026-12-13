import assert from 'node:assert/strict';
import test from 'node:test';
import {
  averageLuminance,
  customChoice,
  customIdOf,
  DEFAULT_WALLPAPER,
  fitWithin,
  inkForLuminance,
  parseWallpaperChoice,
} from './wallpapers.ts';

test('照片按比例缩到范围以内，小图保持原尺寸', () => {
  assert.deepEqual(fitWithin(5120, 2880, 2560, 1600), { width: 2560, height: 1440 });
  assert.deepEqual(fitWithin(1200, 4000, 2560, 1600), { width: 480, height: 1600 });
  assert.deepEqual(fitWithin(800, 600, 2560, 1600), { width: 800, height: 600 });
});

test('亮照片用深色字，暗照片用浅色字，透明像素不计入', () => {
  const white = new Uint8ClampedArray([255, 255, 255, 255, 255, 255, 255, 255]);
  const black = new Uint8ClampedArray([0, 0, 0, 255, 0, 0, 0, 255]);
  const transparentOverBlack = new Uint8ClampedArray([255, 255, 255, 0, 0, 0, 0, 255]);
  assert.equal(averageLuminance(white), 1);
  assert.equal(inkForLuminance(averageLuminance(white)), 'dark');
  assert.equal(inkForLuminance(averageLuminance(black)), 'light');
  assert.equal(averageLuminance(transparentOverBlack), 0);
});

test('墙纸选择只接受内置标识或照片标识，其余回到默认墙纸', () => {
  assert.equal(parseWallpaperChoice('dusk'), 'dusk');
  assert.equal(parseWallpaperChoice(customChoice('abc')), 'custom:abc');
  assert.equal(parseWallpaperChoice('custom:'), DEFAULT_WALLPAPER);
  assert.equal(parseWallpaperChoice('nope'), DEFAULT_WALLPAPER);
  assert.equal(parseWallpaperChoice(null), DEFAULT_WALLPAPER);
  assert.equal(customIdOf('custom:abc'), 'abc');
  assert.equal(customIdOf('lime'), undefined);
});
