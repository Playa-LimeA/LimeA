import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_MARKDOWN_TYPOGRAPHY } from '../../../shared/contracts/appearance.ts';
import { applyMarkdownTypography } from './markdown-typography.ts';

test('markdown typography writes non-default values and clears defaults', () => {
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
    applyMarkdownTypography({
      ...DEFAULT_MARKDOWN_TYPOGRAPHY,
      fontSize: 16,
      letterSpacing: 0.05,
      strongWeight: 700,
    });
    assert.equal(properties.get('--ui-message-font-size'), '16px');
    assert.equal(properties.get('--ui-tracking-prose'), '0.05em');
    assert.equal(properties.get('--ui-message-strong-weight'), '700');
    assert.equal(properties.has('--ui-message-line-height'), false);
    assert.equal(properties.has('--ui-message-heading-1-size'), false);

    applyMarkdownTypography({ ...DEFAULT_MARKDOWN_TYPOGRAPHY });
    assert.equal(properties.size, 0);
  } finally {
    Reflect.deleteProperty(globalThis, 'document');
  }
});
