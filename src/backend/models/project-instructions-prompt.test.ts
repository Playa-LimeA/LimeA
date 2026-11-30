import assert from 'node:assert/strict';
import test from 'node:test';
import type { ModelMessage } from 'ai';
import { getOfferingsOfProvider } from '@limea/model-catalog';
import { protocolStream } from '../../../tests/fixtures/model-protocol-stream.ts';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import { DEFAULT_USER_PROFILE } from '../../shared/contracts/user-profile.ts';
import { createModelDriver } from '../bootstrap/model-driver.ts';

type StreamInput = Parameters<ModelDriver['stream']>[0];
const project = 'PROJECT-RULE-5310\nRun the project checks before answering.';
const oldQuestion = 'Earlier user question';
const question = 'Current user question';
const runtime = 'Runtime notice';
const history: readonly ModelMessage[] = [
  { role: 'user', content: oldQuestion },
  { role: 'assistant', content: 'Earlier reply' },
  { role: 'user', content: [{ type: 'text', text: question }] },
  {
    role: 'assistant',
    content: [{ type: 'tool-call', toolCallId: 'lookup', toolName: 'Read', input: {} }],
  },
  {
    role: 'tool',
    content: [
      {
        type: 'tool-result',
        toolCallId: 'lookup',
        toolName: 'Read',
        output: { type: 'text', value: 'Tool result' },
      },
    ],
  },
  { role: 'user', content: runtime },
];

type WireMessage = { role?: string; content?: string | { text?: string }[] };
type WireRequest = {
  messages?: WireMessage[];
  input?: WireMessage[];
  system?: { text?: string }[];
  instructions?: string;
};
function textParts(message: Pick<WireMessage, 'content'>): string[] {
  return typeof message.content === 'string'
    ? [message.content]
    : (message.content ?? []).flatMap((part) => (part.text ? [part.text] : []));
}

async function fixture(
  protocol: 'chat-completions' | 'anthropic' | 'responses',
  options?: {
    window?: number;
    mode?: Parameters<typeof createModelDriver>[8];
    variant?: Parameters<typeof createModelDriver>[9];
  },
) {
  const offering = getOfferingsOfProvider('deepseek').find(
    (record) => record.apiModelId === 'deepseek-v4-pro',
  );
  assert.ok(offering);
  const requests: WireRequest[] = [];
  const driver = await createModelDriver(
    {
      offeringId: offering.id,
      apiKey: 'project-instructions-test-key',
      baseURL: 'https://example.test',
      protocol,
      contextWindow: options?.window ?? 64_000,
      settings: { maxOutputTokens: 128 },
    },
    'off',
    {
      fetch: async (_url, request) => {
        requests.push(JSON.parse(String(request?.body)) as WireRequest);
        return new Response(protocolStream(protocol), {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    },
    { ...DEFAULT_USER_PROFILE, replyLanguage: 'en-US' },
    undefined,
    undefined,
    undefined,
    undefined,
    options?.mode,
    options?.variant,
  );
  return async (overrides: Partial<StreamInput>) => {
    for await (const event of driver.stream({
      messages: history,
      signal: new AbortController().signal,
      projectInstructions: { text: project, userMessageIndex: 2 },
      workspaceRoot: 'C:\\project',
      runtimeSuffixStart: 5,
      ...overrides,
    })) {
      assert.notEqual(event.type, 'error');
    }
    const request = requests.at(-1);
    assert.ok(request);
    return request;
  };
}

for (const protocol of ['chat-completions', 'anthropic', 'responses'] as const) {
  test(`${protocol} keeps project guidance on the actual current user message`, async () => {
    const before = structuredClone(history);
    const request = await fixture(protocol);
    let memoryReceived: readonly ModelMessage[] | undefined;
    const body = await request({
      prepareContext: async () => ({
        instructionSuffix: '',
        appendedMessages: [{ role: 'user', content: 'Memory reference' }],
        receipt: { snapshotId: 'memory', omitted: [], details: {} },
      }),
      onContextPrepared: ({ messages }) => {
        memoryReceived = messages;
      },
    });
    assert.ok(memoryReceived);
    assert.ok(!JSON.stringify(memoryReceived).includes(project));
    assert.deepEqual(history, before);

    const messages = body.messages ?? body.input ?? [];
    const owner = messages.find(
      (message) => message.role === 'user' && textParts(message).includes(question),
    );
    assert.ok(owner);
    assert.deepEqual(textParts(owner).slice(0, 2), [
      `Project instructions (AGENTS.md)\n\n${project}`,
      question,
    ]);
    const userParts = messages.filter((message) => message.role === 'user').flatMap(textParts);
    assert.equal(userParts[0], oldQuestion);
    assert.ok(userParts.indexOf(runtime) > userParts.indexOf(question));
    assert.equal(userParts.filter((part) => part.includes('PROJECT-RULE-5310')).length, 1);
    const system =
      body.instructions ??
      (body.system
        ? textParts({ content: body.system }).join('\n')
        : messages
            .filter((message) => message.role === 'system' || message.role === 'developer')
            .flatMap(textParts)
            .join('\n'));
    assert.match(system, /Explicit user directions and application rules take priority/);
    assert.doesNotMatch(system, /PROJECT-RULE-5310/);
  });
}

test('omitted project guidance leaves the base model request intact', async () => {
  const request = await fixture('chat-completions', { window: 1024 });
  assert.deepEqual(await request({}), await request({ projectInstructions: undefined }));

  const unknownWindow = await fixture('chat-completions', { window: 0 });
  assert.deepEqual(
    await unknownWindow({}),
    await unknownWindow({ projectInstructions: undefined }),
  );

  const normal = await fixture('chat-completions');
  const messages: ModelMessage[] = [
    {
      role: 'user',
      content: [
        { type: 'text', text: question },
        { type: 'file', mediaType: 'image/png', data: { type: 'data', data: new Uint8Array([0]) } },
      ],
    },
  ];
  const input = { messages, runtimeSuffixStart: 1 };
  assert.deepEqual(
    await normal({ ...input, projectInstructions: { text: project, userMessageIndex: 0 } }),
    await normal({ ...input, projectInstructions: undefined }),
  );
  assert.deepEqual(
    await normal({ projectInstructions: { text: project, userMessageIndex: 1 } }),
    await normal({ projectInstructions: undefined }),
  );
});

test('project instructions stay out of summaries and isolated or non-work requests', async () => {
  const main = await fixture('chat-completions');
  const chat = await fixture('chat-completions', { mode: 'chat' });
  const sideChat = await fixture('chat-completions', { variant: 'side-chat' });
  const projectInstructions = { text: project, userMessageIndex: 0 };
  const messages: ModelMessage[] = [{ role: 'user', content: question }];
  for (const response of [
    await main({ projectInstructions, messages, contextSummary: true }),
    await main({ projectInstructions, messages, privateTask: { inheritCharacter: false } }),
    await main({ projectInstructions, messages, exclusiveTools: true }),
    await main({ projectInstructions, messages, workspaceRoot: undefined }),
    await chat({ projectInstructions, messages }),
    await sideChat({ projectInstructions, messages }),
  ]) {
    assert.doesNotMatch(JSON.stringify(response), /PROJECT-RULE-5310|AGENTS\.md/);
  }
});
