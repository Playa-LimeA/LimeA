import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import { protocolStream, textMessages } from './fixtures/model-protocol-stream.mjs';

test(
  '真实思考菜单按模型切换档位，自定义默认、关闭与协议绑定进入请求',
  { timeout: 90000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-reasoning-electron-'));
    const requests = [];
    const server = createServer(async (request, response) => {
      const body = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString('utf8'));
      const protocol = request.url.endsWith('/messages')
        ? 'anthropic'
        : request.url.endsWith('/responses')
          ? 'responses'
          : 'chat-completions';
      requests.push({ protocol, body });
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.end(protocolStream(protocol, { chunks: ['推理选择测试完成'] }));
    });
    let application;
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const environment = { ...process.env, LIMEA_USER_DATA_DIR: directory };
      delete environment.ELECTRON_RUN_AS_NODE;
      delete environment.ELECTRON_RENDERER_URL;
      application = await electron.launch({
        executablePath: electronPath,
        args: [resolve('.')],
        env: environment,
      });
      const page = await application.firstWindow();
      await waitForReady(page);
      const profiles = await page.evaluate(async (baseURL) => {
        const channels = (await window.limea.listModelServices()).flatMap(
          (vendor) => vendor.channels,
        );
        const saved = [];
        for (const [name, providerId, protocol, custom] of [
          ['目录档位测试', 'deepseek', 'chat-completions', false],
          ['开关测试', 'minimax-cn', 'anthropic', false],
          ['自定义档位测试', 'minimax-cn', 'anthropic', true],
        ]) {
          const channel = channels.find((entry) => entry.providerId === providerId);
          const models =
            providerId === 'deepseek'
              ? channel.models.slice(0, 2)
              : [channel.models.find((entry) => entry.apiModelId === 'MiniMax-M3')];
          const settings = await window.limea.saveModelSettings({
            name,
            providerId,
            protocol,
            baseURL,
            makeActive: false,
            apiKey: 'reasoning-ui-test-only',
            defaultOfferingId: models[0].offeringId,
            models: models.map((model) => ({
              offeringId: model.offeringId,
              settings: { maxOutputTokens: custom ? 8192 : 128 },
              ...(custom
                ? {
                    metadata: {
                      reasoning: {
                        protocol,
                        levels: ['brief', 'deep'],
                        defaultLevel: 'brief',
                        allowOff: true,
                        mapping: 'custom',
                        patches: {
                          brief: { thinking: { type: 'enabled', budget_tokens: 1024 } },
                          deep: { thinking: { type: 'enabled', budget_tokens: 4096 } },
                          off: { thinking: { type: 'disabled' } },
                        },
                      },
                    },
                  }
                : {}),
            })),
          });
          saved.push(settings.profiles.find((profile) => profile.name === name));
        }
        return saved;
      }, `http://127.0.0.1:${server.address().port}`);
      await page.reload();
      await page.waitForFunction(() =>
        document.querySelector('.chat-composer-profile-select [role="combobox"]'),
      );
      await page.evaluate(() => {
        window.__reasoningEvents = [];
        window.limea.onChatEvent((event) => window.__reasoningEvents.push(event));
      });
      const chooseProfile = async (profile) => {
        await page.locator('.chat-composer-profile-select [role="combobox"]').click();
        await page.getByRole('option', { name: profile.name, exact: true }).click();
        await page.waitForFunction(
          (profileId) =>
            window.limea
              .getModelSettings()
              .then((settings) => settings.activeProfileId === profileId),
          profile.profileId,
        );
        await page.waitForFunction((name) => {
          const trigger = document.querySelector('.chat-composer-profile-select [role="combobox"]');
          return trigger?.getAttribute('title') === name && !trigger.disabled;
        }, profile.name);
      };
      const effort = page.getByRole('combobox', { name: '推理强度', exact: true });
      const send = async () => {
        const count = requests.length + 1;
        await page.locator('.cy-composer textarea').fill(`推理请求${count}`);
        await page.locator('.cy-composer textarea').press('Enter');
        await page.waitForFunction(
          (count) =>
            window.__reasoningEvents.filter(
              (event) => event.type === 'run-finished' && event.status === 'completed',
            ).length === count,
          count,
        );
        assert.equal(requests.length, count);
        await page.waitForFunction(() => !document.querySelector('.cy-composer textarea').readOnly);
        return requests.at(-1).body;
      };
      await chooseProfile(profiles[0]);
      await effort.click();
      assert.deepEqual(await page.getByRole('option').allTextContents(), [
        '思考 · 自动',
        '思考 · low',
        '思考 · high',
        '思考 · max',
      ]);
      await mkdir(resolve('artifacts'), { recursive: true });
      await page.screenshot({ path: resolve('artifacts/reasoning-menu.png') });
      await page.getByRole('option', { name: '思考 · high', exact: true }).click();
      assert.equal((await send()).reasoning_effort, 'high');
      const anotherModel = profiles[0].models[1].offeringId;
      await page.locator('.chat-composer-offering-select [role="combobox"]').click();
      await page.locator(`[role="option"][data-state="unchecked"]`).first().click();
      await page.waitForFunction(
        (offeringId) =>
          window.limea.getModelSettings().then((settings) => settings.offeringId === offeringId),
        anotherModel,
      );
      assert.match(await effort.textContent(), /自动/);
      assert.equal((await send()).reasoning_effort, undefined);
      await chooseProfile(profiles[1]);
      assert.equal(await effort.isDisabled(), false);
      assert.match(await effort.textContent(), /关闭/);
      await effort.click();
      assert.deepEqual(await page.getByRole('option').allTextContents(), [
        '思考 · 开启',
        '思考 · 关闭',
      ]);
      await page.screenshot({ path: resolve('artifacts/reasoning-toggle-menu.png') });
      await page.getByRole('option', { name: '思考 · 开启', exact: true }).click();
      assert.deepEqual((await send()).thinking, { type: 'adaptive' });
      await effort.click();
      await page.getByRole('option', { name: '思考 · 关闭', exact: true }).click();
      assert.deepEqual((await send()).thinking, { type: 'disabled' });
      await chooseProfile(profiles[2]);
      assert.match(await effort.getAttribute('title'), /brief/);
      assert.deepEqual((await send()).thinking, { type: 'enabled', budget_tokens: 1024 });
      await effort.click();
      await page.getByRole('option', { name: '思考 · deep', exact: true }).click();
      assert.deepEqual((await send()).thinking, { type: 'enabled', budget_tokens: 4096 });
      await effort.click();
      await page.getByRole('option', { name: '思考 · 关闭', exact: true }).click();
      assert.deepEqual((await send()).thinking, { type: 'disabled' });
      await page.evaluate(async (profile) => {
        await window.limea.saveModelSettings({
          profileId: profile.profileId,
          name: profile.name,
          providerId: profile.providerId,
          protocol: 'responses',
          defaultOfferingId: profile.defaultOfferingId,
          models: profile.models,
          baseURL: profile.baseURL,
          makeActive: true,
        });
      }, profiles[2]);
      await page.reload();
      await waitForReady(page);
      await page.waitForFunction(
        () =>
          document.querySelector('.chat-composer-reasoning-select [role="combobox"]')?.disabled ===
          false,
      );
      assert.match(await effort.textContent(), /关闭/);
      const result = await page.evaluate(async () => {
        const sessions = await window.limea.listSessions();
        try {
          await window.limea.startRun({
            sessionId: null,
            requestKey: 'illegal-effort',
            content: '不能发起',
            reasoningLevel: 'deep',
          });
          return { rejected: false };
        } catch {
          const after = await window.limea.listSessions();
          return { rejected: true, unchanged: sessions.items.length === after.items.length };
        }
      });
      assert.deepEqual(result, { rejected: true, unchanged: true });
      assert.equal(requests.length, 7);
      const hiddenProfiles = await page.evaluate(async (baseURL) => {
        const channel = (await window.limea.listModelServices())
          .flatMap((vendor) => vendor.channels)
          .find((item) => item.providerId === 'anthropic');
        const model = channel.models.find((item) => item.apiModelId === 'claude-fable-5-1');
        await window.limea.saveModelSettings({
          name: '温度限制测试',
          providerId: 'anthropic',
          protocol: 'anthropic',
          apiKey: 'temperature-ui-test-only',
          baseURL,
          makeActive: false,
          defaultOfferingId: model.offeringId,
          models: [{ offeringId: model.offeringId, settings: { temperature: 0.7 } }],
        });
        const catalog = (await window.limea.listModelServices()).flatMap(
          (vendor) => vendor.channels,
        );
        const profiles = [];
        for (const [name, providerId, apiModelId] of [
          ['没有思考能力', 'openai', 'gpt-4.1'],
          ['不能关闭思考', 'zhipuai', 'glm-5.3'],
          ['MiniMax旧款', 'minimax-cn', 'MiniMax-M2.7'],
        ]) {
          const channel = catalog.find((item) => item.providerId === providerId);
          const model = channel.models.find((item) => item.apiModelId === apiModelId);
          const settings = await window.limea.saveModelSettings({
            name,
            providerId,
            protocol: 'chat-completions',
            baseURL,
            apiKey: 'hidden-ui-test-only',
            makeActive: false,
            defaultOfferingId: model.offeringId,
            models: [{ offeringId: model.offeringId, settings: {} }],
          });
          profiles.push(settings.profiles.find((profile) => profile.name === name));
        }
        return profiles;
      }, `http://127.0.0.1:${server.address().port}`);
      await page.reload();
      await waitForReady(page);
      for (const profile of hiddenProfiles) {
        await chooseProfile(profile);
        assert.equal(await effort.count(), 0, `${profile.name}不应显示思考控件`);
        assert.equal(
          await page.locator('.chat-composer-reasoning-select').count(),
          0,
          '隐藏后不留空容器',
        );
      }
      await page.screenshot({ path: resolve('artifacts/reasoning-hidden.png') });
      await chooseProfile(profiles[1]);
      assert.match(await effort.textContent(), /关闭/, '切回 M3 使用当前协议默认值');
      await page.locator('.sidebar-settings').click();
      await page
        .locator('.settings-profile-card')
        .filter({ hasText: '温度限制测试' })
        .getByRole('button', { name: '编辑', exact: true })
        .click();
      await page.getByRole('button', { name: /^模型参数 / }).click();
      const parameters = page.getByRole('dialog');
      assert.equal(await parameters.getByLabel('温度', { exact: true }).isDisabled(), true);
      assert.equal(await parameters.getByLabel('温度', { exact: true }).inputValue(), '0.7');
      assert.match(
        await parameters.locator('#model-temperature-hint').textContent(),
        /不支持温度.*不发送/,
      );
      await parameters.locator('summary').click();
      assert.match(await parameters.textContent(), /控制方式：档位；关闭思考：未知/);
      await page.screenshot({ path: resolve('artifacts/catalog-parameters.png') });
      await parameters.getByRole('button', { name: '取消', exact: true }).click();
      assert.equal(requests.length, 7);
    } finally {
      server.closeAllConnections();
      await application?.close();
      await new Promise((resolve) => server.close(resolve));
      assert.ok(
        resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-reasoning-electron-'))),
      );
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);

function frame(delta, finish = null) {
  return `data: ${JSON.stringify({ id: 'local', object: 'chat.completion.chunk', created: 1, model: 'local-test', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

async function waitForReady(page) {
  await page.evaluate(async () => {
    const ready = Promise.withResolvers();
    const accept = (state) => {
      if (state.phase === 'shell-ready') ready.resolve();
      else if (state.phase === 'failed' || state.phase === 'quitting')
        ready.reject(new Error('宿主未能就绪'));
    };
    const unsubscribe = window.limea.onStartupStateChanged(accept);
    const timer = setTimeout(() => ready.reject(new Error('宿主就绪超时')), 15000);
    try {
      accept(await window.limea.getStartupState());
      await ready.promise;
    } finally {
      clearTimeout(timer);
      unsubscribe();
    }
  });
}

test(
  '真实界面经受限桥接和模型 SDK 流式完成、请求去重、取消及重启读取',
  { timeout: 90000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-harness-electron-'));
    const requests = [];
    const cancelledConnection = Promise.withResolvers();
    const server = createServer(async (request, response) => {
      const body = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString('utf8'));
      requests.push({ path: request.url, body });
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(frame({ role: 'assistant' }));
      if (body.messages.at(-1).content === '取消演示') {
        response.write(frame({ content: '取消前片段' }));
        response.on('close', () => cancelledConnection.resolve());
      } else {
        response.end(frame({ content: '第一轮回答' }) + frame({}, 'stop') + 'data: [DONE]\n\n');
      }
    });
    let application;
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const environment = { ...process.env, LIMEA_USER_DATA_DIR: directory };
      delete environment.ELECTRON_RUN_AS_NODE;
      delete environment.ELECTRON_RENDERER_URL;
      application = await electron.launch({
        executablePath: electronPath,
        args: [resolve('.')],
        env: environment,
      });
      const page = await application.firstWindow();
      await waitForReady(page);
      assert.equal(
        (await page.evaluate(() => window.limea.getStartupState())).phase,
        'shell-ready',
      );
      await page.evaluate(async (baseURL) => {
        const channels = (await window.limea.listModelServices()).flatMap(
          (vendor) => vendor.channels,
        );
        const channel = channels.find((value) => value.providerId === 'deepseek');
        const offeringId = channel.defaultOfferingId;
        await window.limea.saveModelSettings({
          name: '内核离线测试',
          providerId: 'deepseek',
          protocol: 'chat-completions',
          defaultOfferingId: offeringId,
          models: [{ offeringId, settings: { maxOutputTokens: 128 } }],
          apiKey: 'local-test-only',
          baseURL,
        });
      }, `http://127.0.0.1:${server.address().port}`);
      await page.reload();
      await page.waitForFunction(
        () => document.querySelector('.cy-composer textarea')?.disabled === false,
      );
      await page.evaluate(() => {
        window.__harnessEvents = [];
        window.limea.onChatEvent((event) => window.__harnessEvents.push(event));
      });
      const input = page.locator('.cy-composer textarea');
      await input.fill('第一问');
      await input.press('Enter');
      await page.waitForFunction(() =>
        window.__harnessEvents.some(
          (event) => event.type === 'run-finished' && event.status === 'completed',
        ),
      );
      await page.waitForFunction(
        () =>
          document.querySelector('.chat-assistant-content')?.textContent?.trim() === '第一轮回答',
      );
      assert.equal(
        (await page.locator('.chat-assistant-content').textContent()).trim(),
        '第一轮回答',
      );
      assert.equal(requests.length, 1);
      assert.equal(requests[0].path, '/chat/completions');
      assert.equal(requests[0].body.max_tokens, 128);
      assert.deepEqual(requests[0].body.messages, [{ role: 'user', content: '第一问' }]);
      const completed = await page.evaluate(() =>
        window.__harnessEvents.find((event) => event.type === 'run-finished'),
      );
      const db = new DatabaseSync(join(directory, 'storage/limea.sqlite'), { readOnly: true });
      let requestKey;
      try {
        requestKey = db
          .prepare('SELECT request_key FROM runs WHERE run_id = ?')
          .get(completed.runId).request_key;
      } finally {
        db.close();
      }
      const repeated = await page.evaluate(
        ({ sessionId, requestKey }) =>
          window.limea.startRun({ sessionId, requestKey, content: '第一问' }),
        { sessionId: completed.sessionId, requestKey },
      );
      assert.equal(repeated.run.status, 'completed');
      assert.equal(repeated.run.runId, completed.runId);
      assert.equal(requests.length, 1);
      await input.fill('取消演示');
      await input.press('Enter');
      await page.waitForFunction(() =>
        window.__harnessEvents.some(
          (event) => event.type === 'output-delta' && event.delta === '取消前片段',
        ),
      );
      await page.getByRole('button', { name: /^(停止|Stop)$/ }).click();
      await page.waitForFunction(() =>
        window.__harnessEvents.some(
          (event) => event.type === 'run-finished' && event.status === 'cancelled',
        ),
      );
      await cancelledConnection.promise;
      assert.equal(requests.length, 2);
      assert.deepEqual(requests[1].body.messages, [
        { role: 'user', content: '第一问' },
        { role: 'assistant', content: '第一轮回答' },
        { role: 'user', content: '取消演示' },
      ]);
      const results = await page.evaluate(
        async (sessionId) => (await window.limea.listMessages({ sessionId })).items,
        completed.sessionId,
      );
      assert.deepEqual(
        results
          .filter((message) => message.role === 'assistant')
          .map((message) => [message.content, message.status]),
        [
          ['第一轮回答', 'complete'],
          ['取消前片段', 'interrupted'],
        ],
      );
      const processExit = once(application.process(), 'exit');
      await application.evaluate(({ app }) => app.quit());
      const [code] = await processExit;
      assert.equal(code, 0);
      await application.close();
      application = await electron.launch({
        executablePath: electronPath,
        args: [resolve('.')],
        env: environment,
      });
      const reopened = await application.firstWindow();
      await waitForReady(reopened);
      const persisted = await reopened.evaluate(
        async (sessionId) => (await window.limea.listMessages({ sessionId })).items,
        completed.sessionId,
      );
      assert.deepEqual(
        persisted.map((message) => [message.messageId, message.content, message.status]),
        results.map((message) => [message.messageId, message.content, message.status]),
      );
      assert.equal(requests.length, 2);
    } finally {
      server.closeAllConnections();
      await application?.close();
      await new Promise((resolve) => server.close(resolve));
      assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-harness-electron-'))));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);

test('桌面在同一会话切换三个协议，保存完整历史并在重启后读回', { timeout: 90000 }, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'limea-harness-protocol-'));
  const requests = [];
  const server = createServer(async (request, response) => {
    const body = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString('utf8'));
    const protocol = request.url.endsWith('/messages')
      ? 'anthropic'
      : request.url.endsWith('/responses')
        ? 'responses'
        : 'chat-completions';
    requests.push({
      protocol,
      path: request.url,
      body,
      authorization: request.headers.authorization,
      apiKey: request.headers['x-api-key'],
    });
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(
      protocolStream(protocol, { model: body.model, chunks: [`第${requests.length}轮回答🌱`] }),
    );
  });
  let application;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const environment = { ...process.env, LIMEA_USER_DATA_DIR: directory };
    delete environment.ELECTRON_RUN_AS_NODE;
    delete environment.ELECTRON_RENDERER_URL;
    application = await electron.launch({
      executablePath: electronPath,
      args: [resolve('.')],
      env: environment,
    });
    const page = await application.firstWindow();
    await waitForReady(page);
    const profiles = await page.evaluate(async (baseURL) => {
      const channels = (await window.limea.listModelServices()).flatMap(
        (vendor) => vendor.channels,
      );
      const inputs = [
        { providerId: 'deepseek', protocol: 'chat-completions', name: '聊天补全测试' },
        { providerId: 'minimax-cn', protocol: 'anthropic', name: '消息协议测试' },
        { providerId: 'moonshotai', protocol: 'responses', name: '响应协议测试' },
      ];
      const profiles = [];
      for (const input of inputs) {
        const channel = channels.find((value) => value.providerId === input.providerId);
        const offeringId = channel.defaultOfferingId;
        const settings = await window.limea.saveModelSettings({
          ...input,
          baseURL,
          makeActive: false,
          defaultOfferingId: offeringId,
          models: [{ offeringId, settings: { maxOutputTokens: 128 } }],
          apiKey: `local-${input.protocol}`,
        });
        profiles.push(settings.profiles.find((profile) => profile.name === input.name));
      }
      return profiles;
    }, `http://127.0.0.1:${server.address().port}/custom`);
    assert.equal(requests.length, 0, '保存和创建模型不能发起网络请求');
    await page.reload();
    await page.waitForFunction(() =>
      document.querySelector('.chat-composer-profile-select [role="combobox"]'),
    );
    await page.evaluate(() => {
      window.__protocolEvents = [];
      window.limea.onChatEvent((event) => window.__protocolEvents.push(event));
    });
    const history = [];
    for (let index = 0; index < profiles.length; index += 1) {
      await page.locator('.chat-composer-profile-select [role="combobox"]').click();
      await page.getByRole('option', { name: profiles[index].name, exact: true }).click();
      await page.waitForFunction(
        (profileId) =>
          window.limea
            .getModelSettings()
            .then((settings) => settings.activeProfileId === profileId),
        profiles[index].profileId,
      );
      const prompt = `第${index + 1}问`;
      const input = page.locator('.cy-composer textarea');
      await input.fill(prompt);
      await input.press('Enter');
      await page.waitForFunction(
        (count) =>
          window.__protocolEvents.filter(
            (event) => event.type === 'run-finished' && event.status === 'completed',
          ).length === count,
        index + 1,
      );
      assert.equal(requests.length, index + 1);
      const request = requests[index];
      assert.equal(request.protocol, profiles[index].protocol);
      const expectedPath =
        request.protocol === 'anthropic'
          ? 'messages'
          : request.protocol === 'responses'
            ? 'responses'
            : 'chat/completions';
      assert.equal(request.path, `/custom/${expectedPath}`);
      assert.equal(
        request.protocol === 'anthropic' ? request.apiKey : request.authorization,
        request.protocol === 'anthropic' ? 'local-anthropic' : `Bearer local-${request.protocol}`,
      );
      history.push({ role: 'user', content: prompt });
      assert.deepEqual(textMessages(request.body, request.protocol), history);
      history.push({ role: 'assistant', content: `第${index + 1}轮回答🌱` });
      await page.waitForFunction(
        (text) =>
          [...document.querySelectorAll('.chat-assistant-content')].some(
            (element) => element.textContent.trim() === text,
          ),
        history.at(-1).content,
      );
    }
    const sessionId = await page.evaluate(
      () => window.__protocolEvents.find((event) => event.type === 'run-finished').sessionId,
    );
    const before = await page.evaluate(
      async (sessionId) => (await window.limea.listMessages({ sessionId })).items,
      sessionId,
    );
    assert.deepEqual(
      before.map(({ role, content }) => ({ role, content })),
      history,
    );
    const processExit = once(application.process(), 'exit');
    await application.evaluate(({ app }) => app.quit());
    assert.equal((await processExit)[0], 0);
    await application.close();
    application = await electron.launch({
      executablePath: electronPath,
      args: [resolve('.')],
      env: environment,
    });
    const reopened = await application.firstWindow();
    await waitForReady(reopened);
    const after = await reopened.evaluate(
      async (sessionId) => (await window.limea.listMessages({ sessionId })).items,
      sessionId,
    );
    assert.deepEqual(
      after.map(({ messageId, content, status }) => ({ messageId, content, status })),
      before.map(({ messageId, content, status }) => ({ messageId, content, status })),
    );
    assert.equal(requests.length, 3);
  } finally {
    server.closeAllConnections();
    await application?.close();
    await new Promise((resolve) => server.close(resolve));
    assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-harness-protocol-'))));
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
