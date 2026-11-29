import assert from 'node:assert/strict';
import test from 'node:test';
import {
  extractTownResidentIds,
  projectTownDirectoryAvatars,
  projectTownEventAvatars,
  townDirectoryRosterLookup,
} from './town-avatar-projection.ts';

test('read-town-events 只为已入住角色补充头像，过滤未入住角色且不暴露磁盘路径', () => {
  const avatars = new Map<string, string>([
    ['alice', 'data:image/png;base64,QUxJQ0U='],
    ['bob', 'data:image/webp;base64,Qk9C'],
    ['outsider', 'data:image/png;base64,T1VUU0lERVI='],
    ['unsafe', 'file:///C:/Users/secret/avatar.png'],
  ]);
  const residents = extractTownResidentIds({
    revision: 1,
    residents: [
      { characterId: 'alice', name: '爱丽丝' },
      { characterId: 'bob', name: '鲍勃' },
      { characterId: 'unsafe', name: '异常路径' },
    ],
  });

  const projected = projectTownEventAvatars(
    {
      events: [
        {
          eventId: 'e1',
          summaryText: '咖啡厅偶遇',
          participants: [
            { characterId: 'alice', name: '爱丽丝', avatar: 'C:\\Windows\\fake.png' },
            { characterId: 'bob', name: '鲍勃' },
            { characterId: 'outsider', name: '未入住路人', avatar: '/etc/passwd' },
            { characterId: 'unsafe', name: '异常路径' },
          ],
        },
      ],
    },
    avatars,
    residents,
    'alice',
    'data:image/png;base64,U0VTU0lPTl9BTElDRQ==',
  ) as {
    events: Array<{
      participants: Array<{ characterId: string; name: string; avatar?: string }>;
    }>;
  };

  const participants = projected.events[0]!.participants;
  // 当前会话绑定角色已入住时沿用会话绑定头像
  assert.equal(participants[0]?.avatar, 'data:image/png;base64,U0VTU0lPTl9BTElDRQ==');
  // 其他已入住角色补充安全 data URL 头像
  assert.equal(participants[1]?.avatar, 'data:image/webp;base64,Qk9C');
  // 未入住角色不补头像，且原本伪造的磁盘路径也被剥离
  assert.equal(participants[2]?.avatar, undefined);
  // 非 data:/blob: 路径不会暴露
  assert.equal(participants[3]?.avatar, undefined);
});

test('住客目录仅复核当前页，并且只给仍入住的角色补充安全头像', () => {
  const result = {
    revision: 14,
    rows: [
      { characterId: 'alice' },
      { characterId: 'departed', avatar: 'file:///private/old.png' },
      { characterId: 'unsafe' },
    ],
  };
  assert.deepEqual(townDirectoryRosterLookup(result), {
    revision: 14,
    characterIds: ['alice', 'departed', 'unsafe'],
  });
  assert.equal(
    townDirectoryRosterLookup({ ...result, rows: Array(25).fill(result.rows[0]) }),
    undefined,
  );
  assert.equal(townDirectoryRosterLookup({ ...result, revision: '14' }), undefined);
  assert.deepEqual(
    projectTownDirectoryAvatars(
      result,
      new Map([
        ['alice', 'data:image/webp;base64,QUxJQ0U='],
        ['departed', 'data:image/png;base64,T0xE'],
        ['unsafe', 'file:///private/unsafe.png'],
      ]),
      new Set(['alice', 'unsafe']),
    ),
    {
      revision: 14,
      rows: [
        { characterId: 'alice', avatar: 'data:image/webp;base64,QUxJQ0U=' },
        { characterId: 'departed' },
        { characterId: 'unsafe' },
      ],
    },
  );
});
