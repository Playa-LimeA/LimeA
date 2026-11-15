import assert from 'node:assert/strict';
import test from 'node:test';
import { inferPaths } from './path-inference.ts';

const environment = { HOME: '/home/u', DATA: '/srv/data' };
const infer = (command: string, cwd = '/home/u/work') =>
  inferPaths({ command, dialect: 'bash', cwd, environment }).map((p) => `${p.mode}:${p.path}`);

test('POSIX：读取、家目录与变量展开', () => {
  assert.deepEqual(infer('cat /etc/hosts'), ['read:/etc/hosts']);
  assert.deepEqual(infer('cat ~/notes.txt'), ['read:/home/u/notes.txt']);
  assert.deepEqual(infer('cat $HOME/a "${DATA}/b c.txt"'), [
    'read:/home/u/a',
    'read:/srv/data/b c.txt',
  ]);
  assert.deepEqual(infer('ls ../other'), ['read:/home/u/other']);
  // 未知变量、命令替换、单引号中的 $ 都不推断。
  assert.deepEqual(infer('cat $UNKNOWN/x'), []);
  assert.deepEqual(infer('cat "$(pwd)/x" `echo /a`'), []);
  assert.deepEqual(infer("cat '/opt/$x'"), []);
  assert.deepEqual(infer("cat '/opt/a b'"), ['read:/opt/a b']);
});

test('POSIX：写命令、重定向与复制目标', () => {
  assert.deepEqual(infer('touch /home/u/export/new.txt'), ['write:/home/u/export/new.txt']);
  assert.deepEqual(infer('mkdir -p /srv/out/a'), ['write:/srv/out/a']);
  assert.deepEqual(infer('echo x > /srv/out/a.txt'), ['write:/srv/out/a.txt']);
  assert.deepEqual(infer('echo x>>/srv/out/a.txt'), ['write:/srv/out/a.txt']);
  assert.deepEqual(infer('make 2>/srv/err.log'), ['write:/srv/err.log']);
  assert.deepEqual(infer('make &>/srv/all.log'), ['write:/srv/all.log']);
  assert.deepEqual(infer('make 2>&1 | tee /srv/t.log'), ['write:/srv/t.log']);
  assert.deepEqual(infer('sort < /srv/in.txt'), ['read:/srv/in.txt']);
  assert.deepEqual(infer('cp /srv/a.txt /opt/dst/'), ['read:/srv/a.txt', 'write:/opt/dst']);
  assert.deepEqual(infer('mv -f ~/a ~/b'), ['read:/home/u/a', 'write:/home/u/b']);
  assert.deepEqual(infer('dd if=/srv/a of=/srv/b'), ['read:/srv/a', 'write:/srv/b']);
});

test('POSIX：语句分隔、前缀命令与通配符', () => {
  assert.deepEqual(infer('cd /srv && cat /srv/a; rm /tmp/x'), [
    'read:/srv',
    'read:/srv/a',
    'write:/tmp/x',
  ]);
  assert.deepEqual(infer('FOO=1 sudo touch /srv/s'), ['write:/srv/s']);
  assert.deepEqual(infer('cat /srv/logs/*.log'), ['read:/srv/logs']);
  assert.deepEqual(infer('cat a\\ b /srv/x\\ y'), ['read:/srv/x y']);
  assert.deepEqual(infer('# cat /secret\ncat /srv/ok'), ['read:/srv/ok']);
  // 命令本身是绝对路径时不当作读取目标。
  assert.deepEqual(infer('/usr/bin/cat /srv/a'), ['read:/srv/a']);
  assert.deepEqual(infer('curl https://example.com/a'), []);
  assert.deepEqual(infer('cat <(ls /srv)'), ['read:/srv']);
});

test('zsh 与 bash 共用 POSIX 推断', () => {
  assert.deepEqual(
    inferPaths({ command: 'cat ~/a', dialect: 'zsh', cwd: '/w', environment }).map((p) => p.path),
    ['/home/u/a'],
  );
});
