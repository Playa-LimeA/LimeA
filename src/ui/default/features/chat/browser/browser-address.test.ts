import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveBrowserAddress } from './browser-address.ts';

test('地址栏支持完整网址、域名、端口、回环地址和原有空白页', () => {
  for (const [text, expected] of [
    [' github.com ', 'https://github.com/'],
    ['example.org:8443/a?b=1#c', 'https://example.org:8443/a?b=1#c'],
    ['HTTP://Example.org/a b', 'http://example.org/a%20b'],
    ['例子.测试', 'https://xn--fsqu00a.xn--0zwm56d/'],
    ['localhost:5173', 'http://localhost:5173/'],
    ['127.0.0.1:3000/path', 'http://127.0.0.1:3000/path'],
    ['[::1]:8080', 'http://[::1]:8080/'],
    ['192.168.1.1', 'https://192.168.1.1/'],
    ['about:blank', 'about:blank'],
  ] as const)
    assert.equal(resolveBrowserAddress(text), expected);
});

test('地址栏只将关键词编码为一个 Bing 查询参数', () => {
  for (const query of [
    '天气',
    '今天的 AI 新闻',
    'C++ & C# ?a=1',
    'site:github.com LimeA',
    '3.14',
    '10:30',
  ]) {
    const url = new URL(resolveBrowserAddress('  ' + query + '  ')!);
    assert.equal(url.origin + url.pathname, 'https://www.bing.com/search');
    assert.deepEqual([...url.searchParams], [['q', query]]);
    assert.equal(url.hash, '');
  }
});

test('无效网址、非网页协议、文件路径、凭证及超长地址不发送给搜索引擎', () => {
  for (const text of [
    '',
    '  ',
    'https://',
    'http://bad host',
    'localhost:99999',
    'javascript:alert(1)',
    'javascript:123',
    'data:text/html,hello',
    'file:///tmp/local',
    'ftp://example.com',
    'https://user:secret@example.com/',
    'user:secret@example.com',
    'C:\\Users\\test',
    '/home/user/notes',
    'https://example.com/\nabc',
    '词'.repeat(1000),
  ])
    assert.equal(resolveBrowserAddress(text), null, text);
});
