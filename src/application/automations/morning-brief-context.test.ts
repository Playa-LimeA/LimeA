import assert from 'node:assert/strict';
import test from 'node:test';
import { createMorningBriefContextService } from './morning-brief-context.ts';
import type { MorningBriefSnapshot } from '../ports/automation-store.ts';
import type { SearchPlan } from '../../shared/contracts/web-search.ts';

function makeSnapshot(overrides: Partial<MorningBriefSnapshot> = {}): MorningBriefSnapshot {
  return {
    automationId: 'mb-1',
    ownerCharacterId: 'char-a',
    presetConfig: { includeWeather: true },
    todayAutomations: [],
    pendingQuestions: { total: 0, sources: [] },
    pendingApprovals: { total: 0, byKind: {}, sources: [] },
    teamWorkTasks: { waitingUserTotal: 0, items: [] },
    queuedColleagueNotesCount: 0,
    ...overrides,
  };
}

const externalPlan: SearchPlan = {
  mode: 'external',
  providerId: 'mock-search',
  providerName: 'Mock Search',
  providerVersion: '1.0.0',
  pluginDigest: 'digest',
  configRevision: 1,
  publicConfig: {
    endpoint: 'https://search.example.com/v1/query',
    credentialConfigured: true,
    options: {},
  },
  routingPolicyVersion: 1,
};

test('morning-brief-context：仅注入允许字段、执行长度截断并隔离其他角色交办', async () => {
  const longTitle = 'A'.repeat(100);
  const longSource = 'S'.repeat(80);
  const now = new Date(2026, 4, 11, 8, 30, 0, 0).getTime();
  const service = createMorningBriefContextService({
    store: {
      getMorningBriefSnapshot: async () =>
        makeSnapshot({
          presetConfig: { includeWeather: false },
          todayAutomations: [
            { title: longTitle, nextRunAt: now + 30 * 60_000, category: 'work' },
            {
              title: '同事跟进',
              nextRunAt: now + 60 * 60_000,
              category: 'member',
              label: longSource,
            },
          ],
          pendingQuestions: {
            total: 2,
            sources: [{ kind: 'work', label: longSource }],
          },
          pendingApprovals: {
            total: 3,
            byKind: { command: 2, file: 1 },
            sources: [{ kind: 'member', label: longSource }],
          },
          teamWorkTasks: {
            waitingUserTotal: 2,
            items: [
              { title: longTitle, status: 'waiting-user', isCurrentOwner: true },
              { title: 'ROLE_B_SECRET_TASK', status: 'waiting-user', isCurrentOwner: false },
            ],
          },
          queuedColleagueNotesCount: 2,
        }),
    },
    readRuntime: async () => ({ weatherSearchAuthorized: true, defaultCity: '上海' }),
    search: {
      externalPlan: () => externalPlan,
      execute: async () => {
        throw new Error('should not be called');
      },
    },
    now: () => now,
  });

  const payload = await service.buildPayload({
    sessionId: 'team-direct:char-a',
    inputMessageId: 'team-schedule:mb-1:1',
  });
  assert.ok(payload);
  assert.equal(payload.todayAutomations[0]!.title.length, 60);
  assert.ok(payload.todayAutomations[0]!.title.endsWith('…'));
  assert.equal(payload.pendingQuestions.sources[0]!.length <= 45, true);
  assert.equal(payload.teamWorkTasks.items.length, 1);
  assert.equal(payload.teamWorkTasks.items[0]!.title.length, 60);
  assert.doesNotMatch(JSON.stringify(payload), /ROLE_B_SECRET_TASK/);
  assert.equal(payload.queuedColleagueNotesCount, 2);

  // 非 team-schedule 输入返回空上下文
  const nonSchedule = await service.modelContext({
    sessionId: 'team-direct:char-a',
    inputMessageId: 'user-msg-1',
  });
  assert.deepEqual(nonSchedule, []);
});

test('morning-brief-context：未授权时不发起搜索且返回 disabled', async () => {
  let called = 0;
  const service = createMorningBriefContextService({
    store: {
      getMorningBriefSnapshot: async () => makeSnapshot({ presetConfig: { includeWeather: true } }),
    },
    readRuntime: async () => ({ weatherSearchAuthorized: false, defaultCity: '北京' }),
    search: {
      externalPlan: () => externalPlan,
      execute: async () => {
        called++;
        return {
          type: 'web-search' as const,
          query: '',
          providerId: 'mock',
          providerName: 'Mock',
          providerVersion: '1.0.0',
          configRevision: 1,
          sources: [],
          truncated: false,
        };
      },
    },
  });

  const payload = await service.buildPayload({
    sessionId: 's',
    inputMessageId: 'team-schedule:mb-1:1',
  });
  assert.deepEqual(payload?.weather, { status: 'disabled' });
  assert.equal(called, 0);
});

test('morning-brief-context：天气四种降级与正常查询截断', async () => {
  const baseRun = { sessionId: 's', inputMessageId: 'team-schedule:mb-1:1' };

  const mockResult = (sources: Array<{ title: string; url: string; snippet?: string }> = []) => ({
    type: 'web-search' as const,
    query: '杭州 今日天气',
    providerId: 'mock-search',
    providerName: 'Mock Search',
    providerVersion: '1.0.0',
    configRevision: 1,
    sources,
    truncated: false,
  });

  // 1. disabled (includeWeather = false)
  {
    let called = 0;
    const service = createMorningBriefContextService({
      store: {
        getMorningBriefSnapshot: async () =>
          makeSnapshot({ presetConfig: { includeWeather: false } }),
      },
      readRuntime: async () => ({ weatherSearchAuthorized: true, defaultCity: '北京' }),
      search: {
        externalPlan: () => externalPlan,
        execute: async () => {
          called++;
          return mockResult();
        },
      },
    });
    assert.deepEqual((await service.buildPayload(baseRun))?.weather, { status: 'disabled' });
    assert.equal(called, 0);
  }

  // 2. missing-city
  {
    let called = 0;
    const service = createMorningBriefContextService({
      store: { getMorningBriefSnapshot: async () => makeSnapshot() },
      readRuntime: async () => ({ weatherSearchAuthorized: true, defaultCity: '   ' }),
      search: {
        externalPlan: () => externalPlan,
        execute: async () => {
          called++;
          return mockResult();
        },
      },
    });
    assert.deepEqual((await service.buildPayload(baseRun))?.weather, { status: 'missing-city' });
    assert.equal(called, 0);
  }

  // 3. search-unavailable
  {
    let called = 0;
    const service = createMorningBriefContextService({
      store: { getMorningBriefSnapshot: async () => makeSnapshot() },
      readRuntime: async () => ({ weatherSearchAuthorized: true, defaultCity: '北京' }),
      search: {
        externalPlan: () => ({
          mode: 'disabled',
          reason: 'search-disabled',
          routingPolicyVersion: 1,
        }),
        execute: async () => {
          called++;
          return mockResult();
        },
      },
    });
    assert.deepEqual((await service.buildPayload(baseRun))?.weather, {
      status: 'search-unavailable',
      reason: 'search-disabled',
    });
    assert.equal(called, 0);
  }

  // 4. failed (search throws)
  {
    const service = createMorningBriefContextService({
      store: { getMorningBriefSnapshot: async () => makeSnapshot() },
      readRuntime: async () => ({ weatherSearchAuthorized: true, defaultCity: '北京' }),
      search: {
        externalPlan: () => externalPlan,
        execute: async () => {
          throw new Error('network timeout');
        },
      },
    });
    assert.deepEqual((await service.buildPayload(baseRun))?.weather, { status: 'failed' });
  }

  // 5. ok (authorized + city + externalPlan)
  {
    let seenOrigin = '';
    const service = createMorningBriefContextService({
      store: { getMorningBriefSnapshot: async () => makeSnapshot() },
      readRuntime: async () => ({ weatherSearchAuthorized: true, defaultCity: '杭州' }),
      search: {
        externalPlan: () => externalPlan,
        execute: async (_input, scope) => {
          seenOrigin = scope.approvedWebOrigin ?? '';
          return mockResult([
            { title: 'T'.repeat(200), url: 'https://example.com', snippet: 'W'.repeat(400) },
          ]);
        },
      },
    });
    const payload = await service.buildPayload(baseRun);
    assert.equal(seenOrigin, 'https://search.example.com');
    assert.equal(payload?.weather.status, 'ok');
    if (payload?.weather.status === 'ok') {
      assert.equal(payload.weather.city, '杭州');
      assert.equal(payload.weather.results[0]!.title.length, 120);
      assert.equal(payload.weather.results[0]!.snippet.length, 240);
    }
  }
});
