import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertBaiduNetdiskErrno,
  baiduNetdiskWireRequest,
  canonicalBaiduNetdiskWrite,
  checkBaiduNetdiskRead,
  resolveBaiduNetdiskToolWrite,
} from './baidu-netdisk-operations.ts';
import { BAIDU_NETDISK_PLUGIN_ID } from '../../../shared/contracts/connections.ts';
import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';

test('Baidu Netdisk read whitelist accepts bounded Open API endpoints and rejects dlink or access_token', () => {
  assert.equal(
    checkBaiduNetdiskRead({
      provider: 'baidu-netdisk',
      method: 'GET',
      url: 'https://pan.baidu.com/rest/2.0/xpan/nas?method=uinfo',
    }),
    'page',
  );
  assert.equal(
    checkBaiduNetdiskRead({
      provider: 'baidu-netdisk',
      method: 'GET',
      url: 'https://pan.baidu.com/api/quota?checkfree=1&checkexpire=1',
    }),
    'page',
  );
  assert.equal(
    checkBaiduNetdiskRead({
      provider: 'baidu-netdisk',
      method: 'GET',
      url: 'https://pan.baidu.com/rest/2.0/xpan/file?method=list&dir=%2Fapps%2FLimeA&limit=50&order=time&desc=1',
    }),
    'children',
  );
  assert.equal(
    checkBaiduNetdiskRead({
      provider: 'baidu-netdisk',
      method: 'GET',
      url: 'https://pan.baidu.com/rest/2.0/xpan/file?method=search&key=report&dir=%2Fapps%2FLimeA&recursion=1',
    }),
    'search',
  );
  assert.equal(
    checkBaiduNetdiskRead({
      provider: 'baidu-netdisk',
      method: 'GET',
      url: 'https://pan.baidu.com/rest/2.0/xpan/multimedia?method=filemetas&fsids=%5B110238770066592812%2C90071992547409931%5D&thumb=1',
    }),
    'page',
  );

  // Rejects dlink, query-injected access_token, traversal, foreign origin, extra headers
  assert.throws(() =>
    checkBaiduNetdiskRead({
      provider: 'baidu-netdisk',
      method: 'GET',
      url: 'https://pan.baidu.com/rest/2.0/xpan/multimedia?method=filemetas&fsids=%5B123%5D&dlink=1',
    }),
  );
  assert.throws(() =>
    checkBaiduNetdiskRead({
      provider: 'baidu-netdisk',
      method: 'GET',
      url: 'https://pan.baidu.com/api/quota?access_token=leaked',
    }),
  );
  assert.throws(() =>
    checkBaiduNetdiskRead({
      provider: 'baidu-netdisk',
      method: 'GET',
      url: 'https://pan.baidu.com/rest/2.0/xpan/file?method=list&dir=%2Fapps%2F..%2Fsecret',
    }),
  );
  assert.throws(() =>
    checkBaiduNetdiskRead({
      provider: 'baidu-netdisk',
      method: 'GET',
      url: 'https://evil.example/api/quota',
    }),
  );
});

test('Baidu Netdisk writes canonicalize, harden paths, and map wire form payloads', () => {
  const createA = resolveBaiduNetdiskToolWrite(
    pluginToolName(BAIDU_NETDISK_PLUGIN_ID, 'create_folder'),
    { path: '/apps/LimeA/Docs', rtype: 1 },
  );
  const createB = canonicalBaiduNetdiskWrite({
    method: 'POST',
    path: '/rest/2.0/xpan/file/create_dir',
    body: { rtype: 1, path: '/apps/LimeA/Docs' },
  });
  assert.equal(createA.hash, createB.hash);
  const createWire = baiduNetdiskWireRequest(createA, 'tok-123');
  assert.equal(
    createWire.url,
    'https://pan.baidu.com/rest/2.0/xpan/file?method=create&access_token=tok-123',
  );
  const createForm = new URLSearchParams(createWire.body);
  assert.equal(createForm.get('path'), '/apps/LimeA/Docs');
  assert.equal(createForm.get('isdir'), '1');
  assert.equal(createForm.get('size'), '0');
  assert.equal(createForm.get('rtype'), '1');

  const move = resolveBaiduNetdiskToolWrite(pluginToolName(BAIDU_NETDISK_PLUGIN_ID, 'move_files'), {
    items: [{ path: '/apps/LimeA/note.md', dest: '/apps/LimeA/Archive' }],
    ondup: 'newcopy',
  });
  const moveWire = baiduNetdiskWireRequest(move, 'tok-123');
  assert.equal(
    moveWire.url,
    'https://pan.baidu.com/rest/2.0/xpan/file?method=filemanager&opera=move&access_token=tok-123',
  );
  const moveForm = new URLSearchParams(moveWire.body);
  assert.equal(moveForm.get('ondup'), 'newcopy');
  assert.deepEqual(JSON.parse(moveForm.get('filelist')!), [
    { path: '/apps/LimeA/note.md', dest: '/apps/LimeA/Archive', newname: 'note.md' },
  ]);

  const del = resolveBaiduNetdiskToolWrite(
    pluginToolName(BAIDU_NETDISK_PLUGIN_ID, 'delete_files'),
    {
      paths: ['/apps/LimeA/old.txt'],
    },
  );
  const delWire = baiduNetdiskWireRequest(del, 'tok-123');
  assert.equal(
    delWire.url,
    'https://pan.baidu.com/rest/2.0/xpan/file?method=filemanager&opera=delete&access_token=tok-123',
  );
  const delForm = new URLSearchParams(delWire.body);
  assert.equal(delForm.get('ondup'), null);
  assert.deepEqual(JSON.parse(delForm.get('filelist')!), ['/apps/LimeA/old.txt']);

  // Path & newname bypass protections
  assert.throws(() =>
    resolveBaiduNetdiskToolWrite(pluginToolName(BAIDU_NETDISK_PLUGIN_ID, 'delete_files'), {
      paths: ['/apps/LimeA'],
    }),
  );
  assert.throws(() =>
    resolveBaiduNetdiskToolWrite(pluginToolName(BAIDU_NETDISK_PLUGIN_ID, 'delete_files'), {
      paths: ['/apps/LimeA/'],
    }),
  );
  assert.throws(() =>
    resolveBaiduNetdiskToolWrite(pluginToolName(BAIDU_NETDISK_PLUGIN_ID, 'delete_files'), {
      paths: ['/apps//LimeA'],
    }),
  );
  assert.throws(() =>
    resolveBaiduNetdiskToolWrite(pluginToolName(BAIDU_NETDISK_PLUGIN_ID, 'rename_file'), {
      items: [{ path: '/apps/LimeA/a.txt', newname: '../b.txt' }],
    }),
  );
  assert.throws(() =>
    resolveBaiduNetdiskToolWrite(pluginToolName(BAIDU_NETDISK_PLUGIN_ID, 'move_files'), {
      items: [{ path: '/apps/LimeA/a.txt', dest: '/apps' }],
    }),
  );
  assert.throws(() =>
    resolveBaiduNetdiskToolWrite(pluginToolName(BAIDU_NETDISK_PLUGIN_ID, 'create_folder'), {
      path: '/apps/LimeA/Sub',
      rtype: 3,
    }),
  );
});

test('assertBaiduNetdiskErrno maps auth, rate limit, rejection, and partial failure codes', () => {
  assert.doesNotThrow(() => assertBaiduNetdiskErrno(JSON.stringify({ errno: 0 }), 'write'));
  for (const code of [-6, 110, 111, 31045]) {
    assert.throws(() => assertBaiduNetdiskErrno(JSON.stringify({ errno: code }), 'read'), {
      code: 'connection-reauthorization-required',
    });
  }
  for (const code of [4, 31034]) {
    assert.throws(() => assertBaiduNetdiskErrno(JSON.stringify({ errno: code }), 'write'), {
      code: 'connection-rate-limited',
    });
  }
  for (const code of [-9, 31066]) {
    assert.throws(() => assertBaiduNetdiskErrno(JSON.stringify({ errno: code }), 'write'), {
      code: 'connection-object-unavailable',
    });
  }
  for (const code of [-7, -8, 2, 31061]) {
    assert.throws(() => assertBaiduNetdiskErrno(JSON.stringify({ errno: code }), 'write'), {
      code: 'connection-write-rejected',
    });
  }
  assert.throws(() => assertBaiduNetdiskErrno(JSON.stringify({ errno: 12 }), 'write'), {
    code: 'connection-write-unknown',
  });
  assert.throws(() => assertBaiduNetdiskErrno('not-json', 'write'), {
    code: 'connection-write-unknown',
  });
});
