import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import electronPath from 'electron';
import { _electron as electron } from 'playwright';
import type { Page } from 'playwright';
import { seedProcessDensity } from './fixtures/process-density.ts';

// electron 默认导出在类型上是跨进程导出对象，运行时才是可执行文件路径。
const electronExecutable: string = electronPath as unknown as string;
import {
  protocolStream,
  RUNTIME_NOTICE_PREFIX,
  conversationTextMessages as textMessages,
} from './fixtures/model-protocol-stream.ts';

// preload 桥接面由主进程实现，其类型无法从 src 导入；这里只声明各断言消费到的最小形状，
// 不复刻后端完整契约，运行时字段以真实桥接为准。
type BridgeVendor = { vendorId: string; channels: BridgeChannel[] };
type BridgeChannel = {
  providerId: string;
  defaultOfferingId: string;
  defaultProtocol: string;
  protocolBaseURLs: Record<string, string>;
  models: BridgeCatalogModel[];
};
type BridgeCatalogModel = { offeringId: string; apiModelId: string; maxOutputTokens?: number };
// 自定义思考档位写入桥接的元数据；patches 只透传不参与断言。
type BridgeReasoningMetadata = {
  protocol: string;
  levels: string[];
  defaultLevel: string;
  allowOff: boolean;
  mapping: string;
  patches: Record<string, unknown>;
};
// 档案模型可携带目录能力覆盖；reasoning 只是其中一个可选维度。
type BridgeModelMetadata = {
  contextWindow?: number;
  input?: Record<string, boolean>;
  nativeWebSearch?: boolean;
  structuredOutput?: boolean;
  reasoning?: BridgeReasoningMetadata;
};
type BridgeModelOffering = {
  offeringId: string;
  settings?: Record<string, number>;
  metadata?: BridgeModelMetadata;
};
type BridgeProfile = {
  profileId: string;
  name: string;
  providerId: string;
  protocol: string;
  baseURL?: string;
  defaultOfferingId?: string | null;
  models: BridgeModelOffering[];
};
type BridgeModelSettingsInput = {
  profileId?: string;
  // 编辑既有档案时可只传 profileId，name 省略表示沿用原值。
  name?: string;
  providerId: string;
  protocol: string;
  baseURL?: string;
  makeActive?: boolean;
  apiKey?: string;
  defaultOfferingId?: string | null;
  models: BridgeModelOffering[];
};
type BridgeMessagePart = {
  kind: string;
  text: string;
  state: string;
  partId: string;
  tool?: { executionId: string };
};
type BridgeSession = {
  sessionId: string;
  workspaceRoot?: string;
  permissionMode?: string;
  reasoningLevel?: string | null;
  preview: string;
};
type BridgeCommandRecord = {
  sessionId: string;
  permissionMode: string;
  cleanupState: string;
  policyVersion: string;
  command: string;
  shell: { file: string };
  executionId: string;
  exitCode: number;
  environment?: { path?: unknown };
};
type BridgeMessage = {
  role: string;
  content: string;
  status: string;
  sessionId: string;
  runId: string;
  messageId: string;
  parts: BridgeMessagePart[];
};
// onChatEvent 事件只声明断言用到的字段（事件流过滤与取消轮 runId）。
type BridgeChatEvent = { type: string; status: string; runId: string };
// 发往本地测试服务器的模型请求体；三种协议的已消费字段并入一个可选形状。
type ModelRequestBody = {
  model?: string;
  max_tokens?: number;
  reasoning_effort?: string;
  thinking?: unknown;
  messages?: { role: string; content: string }[];
  system?: string;
  instructions?: string;
  input?: { role: string; content: string }[];
};
type LimeaBridge = {
  computerRequest(input: { kind: 'view' }): Promise<{
    enabled: boolean;
    task?: unknown;
    selection?: unknown;
  }>;
  listModelServices(): Promise<BridgeVendor[]>;
  saveModelSettings(input: BridgeModelSettingsInput): Promise<{
    profiles: BridgeProfile[];
    baseURL?: string;
  }>;
  getModelSettings(): Promise<{
    activeProfileId: string;
    offeringId: string;
    configured?: boolean;
    baseURL?: string;
    settings?: Record<string, number>;
    profiles: BridgeProfile[];
  }>;
  selectModelProfile(profileId: string, offeringId?: string): Promise<unknown>;
  onChatEvent(listener: (event: BridgeChatEvent) => void): () => void;
  onStartupStateChanged(listener: (state: { phase: string }) => void): () => void;
  getStartupState(): Promise<{ phase: string }>;
  getSandboxState(): Promise<{ status: string }>;
  getWindowState(): Promise<{ isMaximized: boolean }>;
  getAppInfo(): Promise<{ name: string; version: string; versions: { electron: string } }>;
  listSessions(): Promise<{ items: BridgeSession[] }>;
  listMessages(input: { sessionId: string }): Promise<{ items: BridgeMessage[] }>;
  startRun(input: {
    sessionId: string | null;
    requestKey: string;
    content: string;
    reasoningLevel?: string;
  }): Promise<{ run: { status: string; runId: string } }>;
  listCommands(sessionId: string): Promise<BridgeCommandRecord[]>;
  getCommandSettings(): Promise<{
    installations: {
      id: string;
      dialect: string;
      version: string;
      file: string;
      available: boolean;
    }[];
    selected: string;
    defaultPermissionMode: string;
  }>;
  saveCommandSettings(selectedId: string): Promise<unknown>;
  listModelAttempts(input: {
    sessionId: string;
    runId: string;
  }): Promise<{ response: { statusCode: number } }[]>;
  listApprovals(sessionId: string): Promise<{ status: string }[]>;
  setPermission(input: { sessionId: string; mode: string }): Promise<unknown>;
  getToolResult(input: { sessionId: string; executionId: string }): Promise<{ content: string }>;
  chooseWorkspace(input: { path: string }): Promise<unknown>;
};

declare global {
  interface Window {
    limea: LimeaBridge;
    __harnessEvents: BridgeChatEvent[];
    __reasoningEvents: BridgeChatEvent[];
    __protocolEvents: BridgeChatEvent[];
  }
}

async function selectComposerModel(page: Page, profileId: string, offeringId: string) {
  await page.locator('.chat-composer-model-trigger').click();
  // 等目录加载后用键盘进入子菜单，避免鼠标跨过其他供应商时切换菜单。
  const provider = page.locator(
    `.chat-model-menu-provider[data-profile-id="${profileId}"]:not([data-disabled])`,
  );
  await provider.waitFor({ state: 'visible' });
  await provider.press('ArrowRight');
  const submenu = page.locator('.chat-model-menu-subcontent[data-state="open"]');
  const model = submenu.locator(
    `.chat-model-menu-item[data-offering-id="${offeringId}"]:not([data-disabled])`,
  );
  await model.waitFor({ state: 'visible' });
  await model.press('Enter');
  await submenu.waitFor({ state: 'hidden' });
}

async function selectReasoningLevel(page: Page, level: string) {
  const effort = page.getByRole('button', { name: /^推理强度:/ });
  if (!(await page.locator('.reasoning-slider-popover').isVisible())) await effort.click();
  const slider = page.getByRole('slider', { name: '推理强度', exact: true });
  const levels: string[] = JSON.parse((await slider.getAttribute('data-levels'))!);
  const index = levels.indexOf(level);
  assert.ok(index >= 0, `缺少真实档位 ${level}`);
  const bounds = await slider.boundingBox();
  assert.ok(bounds);
  await slider.click({
    position: { x: 14 + ((bounds.width - 28) * index) / (levels.length - 1), y: 16 },
  });
  await slider.press('Escape');
}

async function captureReasoningSlider(page: Page, path: string) {
  await page.locator('.reasoning-slider-heading').click();
  await page.locator('.reasoning-slider').evaluate(async (element) => {
    const transitions = ['.reasoning-slider-thumb', '.reasoning-slider-fill'].flatMap((selector) =>
      element
        .querySelector(selector)!
        .getAnimations()
        .filter((animation) => animation.effect!.getTiming().iterations !== Infinity),
    );
    await Promise.all(transitions.map((animation) => animation.finished));
  });
  await page.locator('.reasoning-slider-popover').screenshot({ path: resolve(path) });
}

test(
  '真实思考滑块按模型切换档位，自定义默认、关闭与协议绑定进入请求',
  { timeout: 90000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-reasoning-electron-'));
    const requests: { protocol: string; body: ModelRequestBody }[] = [];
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
      const environment: NodeJS.ProcessEnv = {
        ...process.env,
        LIMEA_DISABLE_SANDBOX_SETUP: '1',
        LIMEA_USER_DATA_DIR: directory,
        LIMEA_SKIP_FIRST_LAUNCH: '1',
      };
      delete environment.ELECTRON_RUN_AS_NODE;
      delete environment.ELECTRON_RENDERER_URL;
      application = await electron.launch({
        executablePath: electronExecutable,
        args: [resolve('.')],
        env: environment,
      });
      const page = await application.firstWindow();
      await waitForReady(page);
      const profiles = await page.evaluate(
        async (baseURL) => {
          const channels = (await window.limea.listModelServices()).flatMap(
            (vendor) => vendor.channels,
          );
          const saved = [];
          for (const [name, providerId, protocol, custom] of [
            ['目录档位测试', 'deepseek', 'chat-completions', false],
            ['开关测试', 'minimax-cn', 'anthropic', false],
            ['自定义档位测试', 'minimax-cn', 'anthropic', true],
            ['单档位测试', 'minimax-cn', 'anthropic', 'single'],
          ] as const) {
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
                          levels: custom === 'single' ? ['brief'] : ['brief', 'deep'],
                          defaultLevel: 'brief',
                          allowOff: custom !== 'single',
                          mapping: 'custom',
                          patches:
                            custom === 'single'
                              ? { brief: { thinking: { type: 'enabled', budget_tokens: 1024 } } }
                              : {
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
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      );
      await page.reload();
      await page.waitForFunction(() => document.querySelector('.chat-composer-model-trigger'));
      await page.evaluate(() => {
        window.__reasoningEvents = [];
        window.limea.onChatEvent((event) => window.__reasoningEvents.push(event));
      });
      const chooseProfile = async (profile: {
        profileId: string;
        defaultOfferingId?: string | null;
        models: { offeringId: string }[];
      }) => {
        await selectComposerModel(
          page,
          profile.profileId,
          profile.defaultOfferingId ?? profile.models[0].offeringId,
        );
        await page.waitForFunction(
          ({ profileId, offeringId }) =>
            window.limea
              .getModelSettings()
              .then(
                (settings) =>
                  settings.activeProfileId === profileId && settings.offeringId === offeringId,
              ),
          {
            profileId: profile.profileId,
            offeringId: profile.defaultOfferingId ?? profile.models[0].offeringId,
          },
        );
      };
      const effort = page.getByRole('button', { name: /^推理强度:/ });
      let answersInCurrentSession = 0;
      const send = async () => {
        const count = requests.length + 1;
        await page.locator('.cy-composer textarea').fill(`推理请求${count}`);
        await page.locator('.cy-composer textarea').press('Enter');
        await waitForSavedAnswers(page, ++answersInCurrentSession);
        assert.equal(requests.length, count);
        await page.waitForFunction(
          () => !document.querySelector<HTMLTextAreaElement>('.cy-composer textarea').readOnly,
        );
        return requests.at(-1)!.body;
      };
      await chooseProfile(profiles[0]);
      await effort.filter({ hasText: '高' }).waitFor();
      const slider = page.getByRole('slider', { name: '推理强度', exact: true });
      const originalWidth = await page.evaluate(() => innerWidth);
      const size = await application.evaluate(({ BrowserWindow }) => {
        const window = BrowserWindow.getAllWindows()[0]!;
        const maximized = window.isMaximized();
        if (maximized) window.unmaximize();
        const size = window.getContentSize();
        const minimum = window.getMinimumSize();
        window.setMinimumSize(360, 460);
        window.setContentSize(520, 700);
        return { size, minimum, maximized };
      });
      await page.waitForFunction(() => innerWidth === 520);
      await effort.click();
      await slider.waitFor();
      await page.keyboard.press('Escape');
      await application.evaluate(({ BrowserWindow }, { size, minimum, maximized }) => {
        const window = BrowserWindow.getAllWindows()[0]!;
        window.setMinimumSize(minimum[0]!, minimum[1]!);
        window.setContentSize(size[0]!, size[1]!);
        if (maximized) window.maximize();
      }, size);
      await page.waitForFunction((width) => innerWidth === width, originalWidth);
      assert.equal((await send()).reasoning_effort, 'high', '未操作滑块时也发送界面显示的初始档位');
      await effort.click();
      assert.deepEqual(JSON.parse((await slider.getAttribute('data-levels'))!), [
        'low',
        'high',
        'max',
      ]);
      assert.equal(await slider.getAttribute('aria-valuetext'), '高');
      assert.equal(
        await page.getByRole('button', { name: '使用模型默认', exact: true }).count(),
        0,
      );
      await slider.press('Home');
      assert.match(await effort.textContent(), /低/, 'Home 选择首个真实档位');
      await slider.press('End');
      assert.match(await effort.textContent(), /极致/);
      assert.equal(await page.locator('.reasoning-slider-fill').getAttribute('data-max'), 'true');
      await mkdir(resolve('artifacts'), { recursive: true });
      await slider.press('Escape');
      await effort.click();
      const sliderBounds = await slider.boundingBox();
      assert.ok(sliderBounds);
      await slider.click({ position: { x: sliderBounds.width - 14, y: 16 } });
      await captureReasoningSlider(page, 'artifacts/reasoning-slider-preview.png');
      await page.emulateMedia({ reducedMotion: 'reduce' });
      assert.equal(
        await page
          .locator('.reasoning-slider-bubble')
          .first()
          .evaluate((element) => getComputedStyle(element).display),
        'none',
      );
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      await page.screenshot({ path: resolve('artifacts/reasoning-menu.png') });
      await page.mouse.move(sliderBounds.x + sliderBounds.width - 14, sliderBounds.y + 16);
      await page.mouse.down();
      await page.mouse.move(sliderBounds.x + sliderBounds.width / 2, sliderBounds.y + 16, {
        steps: 8,
      });
      await page.mouse.up();
      assert.equal(await slider.getAttribute('aria-valuetext'), '高', '实际拖动吸附到模型档位');
      await selectReasoningLevel(page, 'low');
      assert.match(await effort.textContent(), /低/, '点击首格选择最低档');
      await selectReasoningLevel(page, 'high');
      assert.equal((await send()).reasoning_effort, 'high');
      assert.match(await effort.textContent(), /高/, '首次发送后保持显式档位');
      assert.equal((await send()).reasoning_effort, 'high', '下一轮继续使用已选择的档位');
      assert.match(await effort.textContent(), /高/);
      await selectReasoningLevel(page, 'low');
      await page.waitForFunction(async () => {
        const sessions = await window.limea.listSessions();
        return sessions.items[0]?.reasoningLevel === 'low';
      });
      const anotherModel = profiles[0].models[1].offeringId;
      await selectComposerModel(page, profiles[0].profileId, anotherModel);
      await page.waitForFunction(
        (offeringId) =>
          window.limea.getModelSettings().then((settings) => settings.offeringId === offeringId),
        anotherModel,
      );
      // 后台已提交不代表渲染进程已完成更新，等待用户实际看到的菜单状态。
      await effort.filter({ hasText: '低' }).waitFor();
      assert.match(await effort.textContent(), /低/, '切换模型后保留新模型支持的会话档位');
      assert.equal((await send()).reasoning_effort, 'low');
      await chooseProfile(profiles[1]);
      await page.locator('.sidebar-action-primary').click();
      await page.locator('.chat-welcome .cy-composer textarea').waitFor();
      answersInCurrentSession = 0;
      assert.equal(await effort.isDisabled(), false);
      assert.match(await effort.textContent(), /关闭/);
      await effort.click();
      assert.deepEqual(JSON.parse((await slider.getAttribute('data-levels'))!), ['off', 'on']);
      assert.equal(
        await page.getByRole('button', { name: '使用模型默认', exact: true }).count(),
        0,
      );
      await slider.press('End');
      await slider.press('Escape');
      await effort.click();
      const toggleBounds = await slider.boundingBox();
      assert.ok(toggleBounds);
      await slider.click({ position: { x: toggleBounds.width - 14, y: 16 } });
      await captureReasoningSlider(page, 'artifacts/reasoning-toggle-preview.png');
      await page.screenshot({ path: resolve('artifacts/reasoning-toggle-menu.png') });
      await selectReasoningLevel(page, 'on');
      assert.deepEqual((await send()).thinking, { type: 'adaptive' });
      assert.match(await effort.textContent(), /开启/, '新会话首次发送后保持思考开启');
      assert.deepEqual((await send()).thinking, { type: 'adaptive' }, '后续对话保持相同思考参数');
      assert.match(await effort.textContent(), /开启/);
      await selectReasoningLevel(page, 'off');
      assert.deepEqual((await send()).thinking, { type: 'disabled' });
      assert.match(await effort.textContent(), /关闭/, '用户选择关闭后仍保持关闭');
      await chooseProfile(profiles[2]);
      assert.match(await effort.textContent(), /关闭/, '自定义映射支持 off 时保留会话选择');
      await page.locator('.sidebar-action-primary').click();
      await page.locator('.chat-welcome .cy-composer textarea').waitFor();
      answersInCurrentSession = 0;
      assert.match(await effort.getAttribute('title'), /brief/);
      assert.deepEqual((await send()).thinking, { type: 'enabled', budget_tokens: 1024 });
      await selectReasoningLevel(page, 'deep');
      assert.deepEqual((await send()).thinking, { type: 'enabled', budget_tokens: 4096 });
      await selectReasoningLevel(page, 'off');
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
          document.querySelector<HTMLElement & { disabled: boolean }>(
            '.chat-composer-reasoning-select button',
          )?.disabled === false,
      );
      assert.match(await effort.textContent(), /关闭/);
      const result = await page.evaluate(async () => {
        const sessions = await window.limea.listSessions();
        try {
          await window.limea.startRun({
            sessionId: null,
            requestKey: 'illegal-effort',
            content: '不能发起',
            reasoningLevel: 'invalid level',
          });
          return { rejected: false };
        } catch {
          const after = await window.limea.listSessions();
          return { rejected: true, unchanged: sessions.items.length === after.items.length };
        }
      });
      assert.deepEqual(result, { rejected: true, unchanged: true });
      assert.equal(requests.length, 10);
      await chooseProfile(profiles[3]);
      await effort.click();
      assert.equal(await page.getByRole('slider').count(), 0, '单一档位不显示无法调节的滑杆');
      assert.match(await effort.textContent(), /brief/);
      assert.equal(await page.locator('.reasoning-slider-heading strong').textContent(), 'brief');
      assert.equal(
        await page.getByRole('button', { name: '使用模型默认', exact: true }).count(),
        0,
      );
      await page.locator('.reasoning-slider-popover').press('Escape');
      const capabilityProfiles = await page.evaluate(
        async (baseURL) => {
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
          for (const [kind, name, providerId, apiModelId] of [
            ['hidden', '没有思考能力', 'xai', 'grok-4.20-0309-non-reasoning'],
            ['forced', '不能关闭思考', 'zhipuai', 'glm-5.3'],
            ['hidden', '固定思考模型', 'zhipuai', 'glm-4.7'],
          ] as const) {
            const channel = catalog.find((item) => item.providerId === providerId);
            const model = channel?.models.find((item) => item.apiModelId === apiModelId);
            if (!model) throw new Error(`目录缺少可调用测试模型：${providerId}/${apiModelId}`);
            const settings = await window.limea.saveModelSettings({
              name,
              providerId,
              protocol: 'chat-completions',
              baseURL,
              apiKey: 'hidden-ui-test-only',
              makeActive: false,
              defaultOfferingId: model.offeringId,
              models: [
                {
                  offeringId: model.offeringId,
                  settings: {},
                  ...(providerId === 'zhipuai'
                    ? {
                        metadata: {
                          reasoning: {
                            protocol: 'chat-completions',
                            levels: ['legacy'],
                            defaultLevel: 'legacy',
                            allowOff: true,
                            mapping: 'custom',
                            patches: {
                              legacy: { thinking: { type: 'enabled', budget_tokens: 4096 } },
                              off: { thinking: { type: 'disabled' } },
                            },
                          },
                        },
                      }
                    : {}),
                },
              ],
            });
            const profile = settings.profiles.find(
              (item) => item.defaultOfferingId === model.offeringId,
            );
            if (!profile) throw new Error(`档案保存后缺失：${model.offeringId}`);
            profiles.push({ kind, profile });
          }
          return profiles;
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      );
      await page.reload();
      await waitForReady(page);
      const hiddenProfiles = capabilityProfiles.filter((item) => item.kind === 'hidden');
      assert.equal(hiddenProfiles.length, 2);
      for (const { profile } of hiddenProfiles) {
        await chooseProfile(profile);
        assert.equal(await effort.count(), 0, `${profile.name}不应显示思考控件`);
        assert.equal(
          await page.locator('.chat-composer-reasoning-select').count(),
          0,
          '隐藏后不留空容器',
        );
      }
      await page.screenshot({ path: resolve('artifacts/reasoning-hidden.png') });
      const forcedProfile = capabilityProfiles.find((item) => item.kind === 'forced');
      assert.ok(forcedProfile);
      await chooseProfile(forcedProfile.profile);
      await effort.click();
      assert.deepEqual(JSON.parse((await slider.getAttribute('data-levels'))!), [
        'low',
        'high',
        'max',
      ]);
      await selectReasoningLevel(page, 'high');
      assert.match(await effort.textContent(), /高/);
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
      assert.equal(requests.length, 10);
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

function frame(delta: Record<string, unknown>, finish: string | null = null) {
  return `data: ${JSON.stringify({ id: 'local', object: 'chat.completion.chunk', created: 1, model: 'local-test', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
}

async function waitForReady(page: Page) {
  await page.evaluate(async () => {
    const ready = Promise.withResolvers<void>();
    const accept = (state: { phase: string }) => {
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
  await page.locator('.chat-composer-model-trigger').waitFor({ state: 'visible' });
}

async function waitForSavedAnswers(page: Page, count: number) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    // 跨桥接读取在 Node 一侧等待 Promise 完成；快照可能比帧订阅先看到终态。
    const saved = await page.evaluate(async (count) => {
      const sessions = await window.limea.listSessions();
      if (!sessions.items[0]) return false;
      const messages = await window.limea.listMessages({ sessionId: sessions.items[0].sessionId });
      return (
        messages.items.filter(
          (message) => message.role === 'assistant' && message.status === 'complete',
        ).length === count
      );
    }, count);
    if (saved) return;
    await delay(50);
  }
  assert.fail(`完成回答未在时限内持久化：${count}`);
}

test(
  '真实界面经受限桥接和模型 SDK 流式完成、请求去重、取消及重启读取',
  { timeout: 90000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-harness-electron-'));
    const requests: { path: string | undefined; body: ModelRequestBody }[] = [];
    const cancelledConnection = Promise.withResolvers<void>();
    const server = createServer(async (request, response) => {
      // 请求体只按断言需要的形状承接，多余字段由运行时透传。
      const body: ModelRequestBody = JSON.parse(
        Buffer.concat(await Array.fromAsync(request)).toString('utf8'),
      );
      requests.push({ path: request.url, body });
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(frame({ role: 'assistant' }));
      // 命令环境提示会追加在消息列表末尾，不能用 at(-1) 识别取消轮。
      if (body.messages.some((message) => message.content === '取消演示')) {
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
      const environment: NodeJS.ProcessEnv = {
        ...process.env,
        LIMEA_DISABLE_SANDBOX_SETUP: '1',
        LIMEA_USER_DATA_DIR: directory,
        LIMEA_SKIP_FIRST_LAUNCH: '1',
      };
      delete environment.ELECTRON_RUN_AS_NODE;
      delete environment.ELECTRON_RENDERER_URL;
      application = await electron.launch({
        executablePath: electronExecutable,
        args: [resolve('.')],
        env: environment,
      });
      const page = await application.firstWindow();
      await waitForReady(page);
      assert.equal(
        (await page.evaluate(() => window.limea.getStartupState())).phase,
        'shell-ready',
      );
      await page.evaluate(
        async (baseURL) => {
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
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      );
      await page.reload();
      await page.waitForFunction(
        () =>
          document.querySelector<HTMLTextAreaElement>('.cy-composer textarea')?.disabled === false,
      );
      await page.evaluate(() => {
        window.__harnessEvents = [];
        window.limea.onChatEvent((event) => window.__harnessEvents.push(event));
      });
      const input = page.locator('.cy-composer textarea');
      await input.fill('第一问');
      await input.press('Enter');
      await waitForSavedAnswers(page, 1);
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
      assert.equal(requests[0].body.messages[0].role, 'system');
      assert.match(requests[0].body.messages[0].content, /conversation-files/);
      assert.deepEqual(textMessages(requests[0].body, 'chat-completions'), [
        { role: 'user', content: '第一问' },
      ]);
      assert.match(JSON.stringify(requests[0].body), /Current device time is/);
      assert.match(
        JSON.stringify(requests[0].body),
        /Current command environment for the next tool calls|Commands are currently unavailable in permission mode/,
      );
      const completed = await page.evaluate(async () => {
        const sessions = await window.limea.listSessions();
        const messages = await window.limea.listMessages({
          sessionId: sessions.items[0].sessionId,
        });
        const message = messages.items.find((message) => message.role === 'assistant');
        return { sessionId: message.sessionId, runId: message.runId, messageId: message.messageId };
      });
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
        [...document.querySelectorAll('.chat-assistant-content')].some(
          (element) => element.textContent?.trim() === '取消前片段',
        ),
      );
      await page.getByRole('button', { name: /^(停止|Stop)$/ }).click();
      await page.waitForFunction(() =>
        window.__harnessEvents.some(
          (event) => event.type === 'message-stream' && event.status === 'interrupted',
        ),
      );
      await cancelledConnection.promise;
      const cancelled = await page.evaluate(() =>
        window.__harnessEvents.find(
          (event) => event.type === 'message-stream' && event.status === 'interrupted',
        ),
      );
      const cancelledDatabase = new DatabaseSync(join(directory, 'storage/limea.sqlite'), {
        readOnly: true,
      });
      try {
        assert.equal(
          cancelledDatabase.prepare('SELECT status FROM runs WHERE run_id = ?').get(cancelled.runId)
            .status,
          'cancelled',
        );
      } finally {
        cancelledDatabase.close();
      }
      assert.equal(requests.length, 2);
      assert.equal(requests[1].body.messages[0].content, requests[0].body.messages[0].content);
      assert.deepEqual(textMessages(requests[1].body, 'chat-completions'), [
        { role: 'user', content: '第一问' },
        { role: 'assistant', content: '第一轮回答' },
        { role: 'user', content: '取消演示' },
      ]);
      const results = await page.evaluate(
        async (sessionId) => (await window.limea.listMessages({ sessionId })).items,
        completed.sessionId,
      );
      assert.equal(
        results.some(({ content }) => content.includes(RUNTIME_NOTICE_PREFIX)),
        false,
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
        executablePath: electronExecutable,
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

for (const protocol of ['anthropic', 'chat-completions', 'responses'] as const) {
  test(
    `${protocol}：推理流切会话和刷新不中断模型，快照接续增量不丢字且尊重手动展开`,
    { timeout: 90000 },
    async () => {
      const directory = await mkdtemp(join(tmpdir(), 'limea-reasoning-view-'));
      await seedProcessDensity(directory, 'compact');
      const nextReasoning = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      const requests: unknown[] = [];
      const initialReasoning = `${Array.from({ length: 48 }, (_, index) => `核实步骤 ${index + 1}`).join('\n')}\n核实最早上下文${'，检查调用记录和运行环境🌱'.repeat(30)}`;
      let closedEarly = false;
      let completed = false;
      const server = createServer(async (request, response) => {
        const body = JSON.parse(Buffer.concat(await Array.fromAsync(request)).toString('utf8'));
        requests.push(body);
        if (protocol === 'anthropic') assert.deepEqual(body.thinking, { type: 'adaptive' });
        else if (protocol === 'responses') assert.deepEqual(body.reasoning, { effort: 'max' });
        else assert.equal(body.reasoning_effort, 'max');
        response.on('close', () => {
          if (!completed) closedEarly = true;
        });
        const wire = protocolStream(protocol, {
          model: body.model,
          reasoning: [initialReasoning, '\n第二段推理🌱'],
          reasoningFormat: protocol === 'responses' ? 'text' : 'summary',
          chunks: ['已核实回答'],
        });
        const after = (marker: string) => wire.indexOf('\n\n', wire.indexOf(marker)) + 2;
        const firstEnd = after('核实最早上下文');
        const secondEnd = after('第二段推理');
        assert.ok(firstEnd > 0 && secondEnd > firstEnd);
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write(wire.slice(0, firstEnd));
        await nextReasoning.promise;
        response.write(wire.slice(firstEnd, secondEnd));
        await finish.promise;
        completed = true;
        response.end(wire.slice(secondEnd));
      });
      let application;
      try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const environment: NodeJS.ProcessEnv = {
          ...process.env,
          LIMEA_DISABLE_SANDBOX_SETUP: '1',
          LIMEA_USER_DATA_DIR: directory,
          LIMEA_SKIP_FIRST_LAUNCH: '1',
        };
        delete environment.ELECTRON_RUN_AS_NODE;
        delete environment.ELECTRON_RENDERER_URL;
        application = await electron.launch({
          executablePath: electronExecutable,
          args: [resolve('.')],
          env: environment,
        });
        const page = await application.firstWindow();
        await waitForReady(page);
        await page.evaluate(
          async ({ baseURL, protocol }) => {
            const channel = (await window.limea.listModelServices())
              .flatMap((vendor) => vendor.channels)
              .find(
                ({ providerId }) =>
                  providerId === (protocol === 'chat-completions' ? 'deepseek' : 'minimax-cn'),
              );
            const offeringId = channel.models.find(
              ({ apiModelId }) =>
                apiModelId ===
                (protocol === 'chat-completions'
                  ? 'deepseek-flash'
                  : protocol === 'responses'
                    ? 'MiniMax-M3.1-Flash'
                    : 'MiniMax-M3'),
            ).offeringId;
            await window.limea.saveModelSettings({
              name: '推理展示离线测试',
              providerId: channel.providerId,
              protocol,
              baseURL,
              defaultOfferingId: offeringId,
              models: [{ offeringId, settings: { maxOutputTokens: 128 } }],
              apiKey: 'reasoning-view-test-only',
            });
          },
          {
            baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}/custom`,
            protocol,
          },
        );
        await page.reload();
        await waitForReady(page);
        await page.waitForFunction(
          () =>
            document.querySelector<HTMLTextAreaElement>('.cy-composer textarea')?.disabled ===
            false,
        );
        const effort = page.getByRole('button', { name: /^推理强度:/ });
        assert.match(
          await effort.textContent(),
          protocol === 'anthropic' ? /关闭/ : /高/,
          '新窗口的思考选择应使用模型默认值',
        );
        await selectReasoningLevel(page, protocol === 'anthropic' ? 'on' : 'max');
        await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'none' });
        await page.locator('.cy-composer textarea').fill('推理展示快照测试');
        await page.locator('.cy-composer textarea').press('Enter');
        const activity = page.locator('.chat-process-trigger.chat-activity');
        const closedActivity = activity.and(page.locator('[aria-expanded="false"]'));
        await closedActivity.click();
        await page.waitForFunction(() =>
          document
            .querySelector('.chat-reasoning-summary')
            ?.textContent?.includes('核实最早上下文'),
        );
        assert.equal(await effort.isDisabled(), false, '运行中允许调整后续模型步骤的思考设置');
        assert.match(
          await effort.textContent(),
          protocol === 'anthropic' ? /开启/ : /极致/,
          '首次发送切换布局时不能丢失思考选择',
        );
        const nextLevel = protocol === 'anthropic' ? 'off' : 'low';
        await selectReasoningLevel(page, nextLevel);
        await page.waitForFunction(async (level) => {
          const sessions = await window.limea.listSessions();
          return sessions.items[0]?.reasoningLevel === level;
        }, nextLevel);
        assert.match(await effort.textContent(), protocol === 'anthropic' ? /关闭/ : /低/);
        assert.equal(requests.length, 1, '改档位不重发已经开始的模型请求');
        assert.equal(closedEarly, false, '改档位不取消当前请求');
        const reasoning = page.locator('.chat-reasoning');
        const trigger = reasoning.locator('.chat-reasoning-trigger');
        assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
        assert.equal(await reasoning.getAttribute('data-state'), 'streaming');
        assert.equal(await reasoning.getAttribute('data-active'), 'true');
        const labelAnimation = () =>
          reasoning.locator('.chat-reasoning-label').evaluate((element) => {
            const highlight = element.querySelector('.text-shimmer-highlight');
            const label = element.querySelector('.text-shimmer-label') ?? element;
            return {
              name: highlight ? getComputedStyle(highlight, '::after').animationName : 'none',
              color: getComputedStyle(label).color,
            };
          });
        assert.equal((await labelAnimation()).name, 'text-shimmer-sweep');
        assert.equal(
          await reasoning
            .locator('.chat-reasoning-icon')
            .evaluate((element) => element.getAnimations().length),
          0,
        );
        const assertInlinePreview = async () => {
          const layout = await trigger.evaluate((element) => {
            const preview = element.querySelector('.chat-reasoning-summary');
            const chevron = element
              .querySelector('.chat-reasoning-chevron')
              .getBoundingClientRect();
            const box = preview.getBoundingClientRect();
            const row = element.getBoundingClientRect();
            return {
              inline:
                preview.parentElement === element && box.top >= row.top && box.bottom <= row.bottom,
              afterChevron: box.left >= chevron.right - 1,
              fits: box.right <= row.right + 1,
              truncated: preview.scrollWidth > preview.clientWidth,
            };
          });
          assert.deepEqual(layout, {
            inline: true,
            afterChevron: true,
            fits: true,
            truncated: true,
          });
        };
        await assertInlinePreview();
        const partId = await reasoning.getAttribute('data-part-id');
        assert.ok(partId);
        await mkdir(resolve('artifacts'), { recursive: true });
        await page.screenshot({ path: resolve('artifacts/reasoning-view-collapsed.png') });
        await trigger.screenshot({ path: resolve('artifacts/reasoning-preview-inline.png') });
        await application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0].setSize(850, 760),
        );
        await assertInlinePreview();
        await trigger.screenshot({ path: resolve('artifacts/reasoning-preview-narrow.png') });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        assert.equal((await labelAnimation()).name, 'none');
        assert.notEqual((await labelAnimation()).color, 'rgba(0, 0, 0, 0)');
        await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' });
        assert.equal((await labelAnimation()).name, 'none');
        assert.notEqual((await labelAnimation()).color, 'rgba(0, 0, 0, 0)');
        await page.emulateMedia({ forcedColors: 'none' });
        await application.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows()[0].setSize(1440, 1000),
        );
        await trigger.click();
        assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
        assert.equal(await reasoning.locator('.chat-reasoning-summary').count(), 0);
        assert.equal((await labelAnimation()).name, 'text-shimmer-sweep');
        const readingPosition = await reasoning
          .locator('.chat-reasoning-content')
          .evaluate((element) => {
            if (element.scrollHeight <= element.clientHeight)
              throw new Error('长推理未形成内部滚动');
            element.scrollTop = 20;
            element.dispatchEvent(new Event('scroll', { bubbles: true }));
            return element.scrollTop;
          });
        nextReasoning.resolve();
        await page.waitForFunction(() =>
          document.querySelector('.chat-reasoning-content')?.textContent?.includes('第二段推理🌱'),
        );
        assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
        assert.equal(
          await reasoning
            .locator('.chat-reasoning-content')
            .evaluate((element) => element.scrollTop),
          readingPosition,
          '用户阅读较早推理时，新增量不能把内部滚动强行拉回底部',
        );
        await page.screenshot({ path: resolve('artifacts/reasoning-view-expanded.png') });
        await page.locator('.sidebar-action-primary').click();
        await page.waitForFunction(() => !document.querySelector('.chat-reasoning'));
        assert.equal(closedEarly, false);
        const session = page.locator('.sidebar-session[title="推理展示快照测试"]');
        await session.click();
        await activity.waitFor();
        if ((await activity.getAttribute('aria-expanded')) === 'false') await activity.click();
        await page.waitForFunction(() =>
          document.querySelector('.chat-reasoning-content')?.textContent?.includes('第二段推理🌱'),
        );
        assert.equal(await reasoning.getAttribute('data-part-id'), partId);
        assert.equal(await trigger.getAttribute('aria-expanded'), 'true');
        assert.equal(requests.length, 1);
        await page.reload();
        await waitForReady(page);
        await session.click();
        await closedActivity.click();
        await page.waitForFunction(() =>
          document.querySelector('.chat-reasoning-summary')?.textContent?.includes('第二段推理🌱'),
        );
        assert.match(
          await effort.textContent(),
          protocol === 'anthropic' ? /关闭/ : /低/,
          '刷新后从会话恢复轮中保存的档位',
        );
        assert.equal(await reasoning.getAttribute('data-part-id'), partId);
        assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
        await trigger.click();
        assert.match(
          await reasoning.locator('.chat-reasoning-content').textContent(),
          /核实最早上下文/,
        );
        assert.match(
          await reasoning.locator('.chat-reasoning-content').textContent(),
          /第二段推理🌱/,
        );
        assert.equal(await page.getByRole('button', { name: /^(停止|Stop)$/ }).count(), 1);
        assert.equal(closedEarly, false, '展示订阅关闭不得取消运行中的模型请求');
        assert.equal(requests.length, 1);
        finish.resolve();
        const worked = page.getByRole('button', { name: /^已工作/ });
        await worked.waitFor();
        assert.equal(await worked.getAttribute('aria-expanded'), 'true', '完成后保留过程展开状态');
        await page.waitForFunction(
          () =>
            document.querySelector('.chat-reasoning')?.getAttribute('data-state') === 'complete',
        );
        await page.waitForFunction(
          () =>
            document.querySelector('.chat-assistant-content')?.textContent?.trim() === '已核实回答',
        );
        assert.equal(
          await trigger.getAttribute('aria-expanded'),
          'true',
          '完成不能覆盖用户手动展开',
        );
        assert.equal(
          await trigger.evaluate((element) => document.activeElement === element),
          true,
          '完成后保留思考按钮上的键盘焦点',
        );
        assert.equal(await reasoning.getAttribute('data-active'), 'false');
        assert.equal((await labelAnimation()).name, 'none');
        assert.equal(await reasoning.locator('.chat-reasoning-summary').count(), 0);
        const stored = await page.evaluate(async () => {
          const sessions = await window.limea.listSessions();
          return (await window.limea.listMessages({ sessionId: sessions.items[0].sessionId }))
            .items;
        });
        const answer = stored.find(({ role }) => role === 'assistant');
        assert.equal(answer.content, '已核实回答');
        assert.deepEqual(
          answer.parts.map(({ kind, text, state }) => [kind, text, state]),
          [
            ['reasoning', `${initialReasoning}\n第二段推理🌱`, 'complete'],
            ['text', '已核实回答', 'complete'],
          ],
        );
        assert.equal(answer.parts[0].partId, partId);
        assert.ok(!JSON.stringify(stored).includes('private-signature-test-only'));
        assert.equal(requests.length, 1);
        await mkdir(resolve('artifacts'), { recursive: true });
        await page.screenshot({
          path: resolve(`artifacts/reasoning-view-complete-${protocol}.png`),
        });
      } finally {
        nextReasoning.resolve();
        finish.resolve();
        server.closeAllConnections();
        await application?.close();
        await new Promise((resolve) => server.close(resolve));
        assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-reasoning-view-'))));
        await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
    },
  );
}

test(
  '桌面在同一会话切换三个协议，独立展示推理、保存正文历史并在重启后读回',
  { timeout: 90000 },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), 'limea-harness-protocol-'));
    const requests: {
      protocol: string;
      path: string | undefined;
      body: ModelRequestBody;
      authorization: string | undefined;
      apiKey: string | string[] | undefined;
    }[] = [];
    const server = createServer(async (request, response) => {
      const body: ModelRequestBody = JSON.parse(
        Buffer.concat(await Array.fromAsync(request)).toString('utf8'),
      );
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
        protocolStream(protocol, {
          model: body.model,
          chunks: [`第${requests.length}轮回答🌱`],
          reasoning: [`第${requests.length}轮可见推理`, '\n完成核实🌱'],
        }),
      );
    });
    let application;
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const environment: NodeJS.ProcessEnv = {
        ...process.env,
        LIMEA_DISABLE_SANDBOX_SETUP: '1',
        LIMEA_USER_DATA_DIR: directory,
        LIMEA_SKIP_FIRST_LAUNCH: '1',
      };
      delete environment.ELECTRON_RUN_AS_NODE;
      delete environment.ELECTRON_RENDERER_URL;
      application = await electron.launch({
        executablePath: electronExecutable,
        args: [resolve('.')],
        env: environment,
      });
      const page = await application.firstWindow();
      await waitForReady(page);
      const profiles = await page.evaluate(
        async (baseURL) => {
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
        },
        `http://127.0.0.1:${(server.address() as AddressInfo).port}/custom`,
      );
      assert.equal(requests.length, 0, '保存和创建模型不能发起网络请求');
      await page.reload();
      await page.waitForFunction(() => document.querySelector('.chat-composer-model-trigger'));
      await page.evaluate(() => {
        window.__protocolEvents = [];
        window.limea.onChatEvent((event) => window.__protocolEvents.push(event));
      });
      const history = [];
      for (let index = 0; index < profiles.length; index += 1) {
        const offeringId =
          profiles[index].defaultOfferingId ?? profiles[index].models[0].offeringId;
        await selectComposerModel(page, profiles[index].profileId, offeringId);
        await page.waitForFunction(
          ({ profileId, offeringId }) =>
            window.limea
              .getModelSettings()
              .then(
                (settings) =>
                  settings.activeProfileId === profileId && settings.offeringId === offeringId,
              ),
          { profileId: profiles[index].profileId, offeringId },
        );
        const prompt = `第${index + 1}问`;
        const input = page.locator('.cy-composer textarea');
        await input.fill(prompt);
        await input.press('Enter');
        await waitForSavedAnswers(page, index + 1);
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
        const actualMessages = textMessages(request.body, request.protocol);
        const instructions =
          request.body.system ??
          request.body.instructions ??
          (request.body.input ?? request.body.messages).filter((message) =>
            ['system', 'developer'].includes(message.role),
          );
        assert.match(JSON.stringify(instructions), /conversation-files/);
        assert.deepEqual(actualMessages, history);
        assert.match(JSON.stringify(request.body), /Current device time is/);
        assert.match(
          JSON.stringify(request.body),
          /Current command environment for the next tool calls|Commands are currently unavailable in permission mode/,
        );
        history.push({ role: 'assistant', content: `第${index + 1}轮回答🌱` });
        await page.waitForFunction(
          (text) =>
            [...document.querySelectorAll('.chat-assistant-content')].some(
              (element) => element.textContent.trim() === text,
            ),
          history.at(-1).content,
        );
        // 一轮完成后过程栏自动收起，需先展开第 index 条消息后再校验思考卡片。
        const processTrigger = page.locator('.chat-process-trigger').nth(index);
        assert.equal(await processTrigger.getAttribute('aria-expanded'), 'false');
        await processTrigger.click();
        const reasoning = page.locator('.chat-reasoning').nth(index);
        assert.equal(
          await reasoning.locator('.chat-reasoning-trigger').getAttribute('aria-expanded'),
          'false',
        );
        assert.equal(await reasoning.locator('.chat-reasoning-content').count(), 0);
        await reasoning.locator('.chat-reasoning-trigger').click();
        assert.equal(
          await reasoning.locator('.chat-reasoning-trigger').getAttribute('aria-expanded'),
          'true',
        );
        assert.match(
          await reasoning.locator('.chat-reasoning-content').textContent(),
          new RegExp(`第${index + 1}轮可见推理`),
        );
        assert.match(
          await reasoning.locator('.chat-reasoning-content').textContent(),
          /完成核实🌱/,
        );
        const html = await page.locator('body').textContent();
        assert.ok(!html.includes('private-signature-test-only'));
        assert.ok(!html.includes('private-encrypted-test-only'));
      }
      const sessionId = await page.evaluate(
        async () => (await window.limea.listSessions()).items[0].sessionId,
      );
      const before = await page.evaluate(
        async (sessionId) => (await window.limea.listMessages({ sessionId })).items,
        sessionId,
      );
      assert.equal(
        before.some(({ content }) => content.includes(RUNTIME_NOTICE_PREFIX)),
        false,
      );
      assert.deepEqual(
        before.map(({ role, content }) => ({ role, content })),
        history,
      );
      for (const [index, message] of before.filter(({ role }) => role === 'assistant').entries()) {
        assert.deepEqual(
          message.parts.map(({ kind, text, state }) => [kind, text, state]),
          [
            ['reasoning', `第${index + 1}轮可见推理\n完成核实🌱`, 'complete'],
            ['text', `第${index + 1}轮回答🌱`, 'complete'],
          ],
        );
      }
      const processExit = once(application.process(), 'exit');
      await application.evaluate(({ app }) => app.quit());
      assert.equal((await processExit)[0], 0);
      await application.close();
      application = await electron.launch({
        executablePath: electronExecutable,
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
        after.map(({ messageId, content, status, parts }) => ({
          messageId,
          content,
          status,
          parts,
        })),
        before.map(({ messageId, content, status, parts }) => ({
          messageId,
          content,
          status,
          parts,
        })),
      );
      await reopened
        .locator('.sidebar-session')
        .filter({ has: reopened.locator('.sidebar-session-title', { hasText: '第1问' }) })
        .click();
      // 三条历史消息的过程栏默认收起，展开后思考卡片才会挂载。
      const processTriggers = reopened.locator('.chat-process-trigger');
      for (let index = 0; index < 3; index += 1) await processTriggers.nth(index).click();
      await reopened.waitForFunction(
        () => document.querySelectorAll('.chat-reasoning').length === 3,
      );
      assert.equal(
        await reopened.locator('.chat-reasoning-trigger[aria-expanded="true"]').count(),
        0,
      );
      assert.equal(requests.length, 3);
    } finally {
      server.closeAllConnections();
      await application?.close();
      await new Promise((resolve) => server.close(resolve));
      assert.ok(resolve(directory).startsWith(resolve(join(tmpdir(), 'limea-harness-protocol-'))));
      await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
  },
);
