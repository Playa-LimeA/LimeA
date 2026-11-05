import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatKnowledgeReferenceHref,
  parseKnowledgeReference,
  parseRenderedKnowledgeReference,
} from './knowledge-reference.ts';

test('知识引用只接受不透明身份，不接受路径和外部地址', () => {
  assert.equal(parseKnowledgeReference('knowledge:citation_123-Ab'), 'citation_123-Ab');
  assert.equal(
    parseRenderedKnowledgeReference(formatKnowledgeReferenceHref('citation_123-Ab')),
    'citation_123-Ab',
  );
  for (const invalid of [
    '../secret',
    'file:///secret',
    'https://example.com',
    'a/b',
    '%2e%2e',
    '',
    'a'.repeat(161),
  ]) {
    assert.equal(parseKnowledgeReference(`knowledge:${invalid}`), null);
    assert.equal(parseRenderedKnowledgeReference(`#limea-knowledge-${invalid}`), null);
  }
  assert.equal(parseRenderedKnowledgeReference('knowledge:citation_123'), null);
});
