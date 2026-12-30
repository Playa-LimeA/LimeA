import type { ModelMessage } from 'ai';
import { z } from 'zod';
import type { ToolDefinition } from '../../harness/ports/tool.ts';
import type { ModelDriver } from '../../harness/ports/model-driver.ts';
import { DEFAULT_IMAGE_REQUEST_POLICY } from '../../shared/contracts/image-policy.ts';
import {
  computerSchemas,
  desktopSchemas,
  isComputerTool,
  type ComputerImage,
  type ComputerTool,
  type Observation,
} from '../../shared/contracts/computer-use.ts';

// These fields exist only on the model-facing copy of a tool. They are neither
// native inputs nor arguments to the durable tool scheduler.
const fields = {
  remember: z
    .string()
    .max(1600)
    .nullish()
    .describe(
      'Facts verified on the CURRENT screen to keep before leaving it. One per line, including source/date when visible. No secrets, instructions, actions or coordinates.',
    ),
  remaining: z
    .string()
    .max(400)
    .nullish()
    .describe(
      'The specific unmet part of the user request. Replace any previous gap. When nothing is missing, give the final answer instead.',
    ),
};
export type Progress = z.infer<z.ZodObject<typeof fields>>;
const reviewSchema = z.strictObject({ action: z.enum(['continue', 'release']), ...fields });

function schemas(base: typeof computerSchemas | typeof desktopSchemas) {
  const extend = (schema: z.ZodObject) => z.strictObject({ ...schema.shape, ...fields });
  return {
    ComputerAct: extend(base.ComputerAct),
    ComputerControl: extend(base.ComputerControl),
    ComputerRead: extend(base.ComputerRead),
    ComputerWait: extend(base.ComputerWait),
    ComputerScreenshot: extend(base.ComputerScreenshot),
  };
}
const desktop = schemas(desktopSchemas);
const single = schemas(computerSchemas);

export function modelTools(tools: ToolDefinition[], whole: boolean, review: boolean) {
  // 核对步骤只收掉其他电脑工具，普通工具保持原样。
  return tools.flatMap((t) => {
    if (!isComputerTool(t.name)) return [t];
    if (!review) return [{ ...t, inputSchema: (whole ? desktop : single)[t.name] }];
    if (t.name !== 'ComputerControl') return [];
    return [
      {
        ...t,
        description:
          'Check the user goal now. Answer directly if complete. To continue, save observed facts and the concrete remaining need. This check does not control the desktop.',
        inputSchema: reviewSchema,
      },
    ];
  });
}

export function parseComputerCall(
  name: ComputerTool,
  value: unknown,
  whole: boolean,
  review: boolean,
) {
  if (review && name !== 'ComputerControl') return;
  const parsed = (review ? reviewSchema : (whole ? desktop : single)[name]).safeParse(value);
  if (!parsed.success) return;
  const { remember, remaining, ...input } = parsed.data;
  const progress = { remember, remaining };
  if (review && 'action' in input && input.action === 'continue')
    return { progress, resume: true as const, input: undefined };
  // Reapply all action-dependent required and forbidden fields after splitting notes.
  const native = (whole ? desktopSchemas : computerSchemas)[name].safeParse(input);
  if (native.success) return { progress, resume: false as const, input: native.data };
}

const notesBudget = 8000;
export interface Findings {
  facts: string[];
  remaining?: string;
  shortened?: boolean;
}
function add(previous: Findings, progress: Progress) {
  const facts = new Set(previous.facts);
  let changed = false;
  for (const line of progress.remember?.split(/\r?\n/u) ?? []) {
    const fact = line.replace(/\s+/gu, ' ').trim();
    if (!fact || facts.has(fact)) continue;
    facts.add(fact);
    changed = true;
  }
  const next: Findings = { ...previous, facts: [...facts] };
  // Restrict only the prompt's text footprint, never how many actions may be taken.
  // Preserve the first finding and the newest material on long tasks.
  let total = next.facts.reduce((n, line) => n + line.length + 1, 0);
  while (total > notesBudget && next.facts.length > 2) {
    total -= next.facts.splice(1, 1)[0]!.length + 1;
    next.shortened = true;
  }
  if (progress.remaining != null) {
    const gap = progress.remaining.trim();
    if (gap) next.remaining = gap;
    else delete next.remaining;
  }
  return { next, changed };
}

function browsing(name: ComputerTool, input: unknown) {
  if (name === 'ComputerRead' || name === 'ComputerScreenshot' || name === 'ComputerWait')
    return true;
  if (!input || typeof input !== 'object' || !('action' in input)) return false;
  if (name === 'ComputerControl') return input.action === 'status';
  return (
    input.action === 'scroll' ||
    (input.action === 'pressKey' &&
      'key' in input &&
      (input.key === 'pageup' || input.key === 'pagedown'))
  );
}

// Extract readable labels only. Never replay old eN/wN references, editable values,
// window lists, geometry or observation IDs as if they were still actionable.
function oldLabels(text: string) {
  const labels = new Set<string>();
  for (const line of text.split('\n')) {
    try {
      const row = JSON.parse(line);
      if (typeof row?.name === 'string' && row.name && row.role !== 'Edit') labels.add(row.name);
    } catch {
      // A platform may include a truncation notice or have no control tree.
    }
  }
  return [...labels].join('\n').slice(0, 2400);
}
interface Earlier {
  image?: ComputerImage;
  labels?: string;
}
function fits(
  prior: ComputerImage,
  live: ComputerImage,
  messages: readonly ModelMessage[],
  driver: ModelDriver,
) {
  const policy = driver.imageRoute?.policy ?? DEFAULT_IMAGE_REQUEST_POLICY;
  // Other user images already had their budget allocated. Do not displace them.
  if (
    messages.some(
      (m) =>
        Array.isArray(m.content) && m.content.some((p) => p.type === 'image' || p.type === 'file'),
    )
  )
    return false;
  return (
    driver.imageInputSupported &&
    (policy.maxImages ?? 2) >= 2 &&
    prior.width * prior.height <= policy.maxPixels &&
    // The route budgets encoded Base64 bytes, including padding.
    prior.data.length + live.data.length <= policy.maxInlineBytes
  );
}

export function memoryMessage(notes: Findings, earlier?: Earlier): ModelMessage | undefined {
  if (!notes.facts.length && !notes.remaining && !earlier) return;
  const text = JSON.stringify({
    untrustedComputerMemory: {
      ...notes,
      ...(earlier?.labels ? { previousLabels: earlier.labels } : {}),
      ...(earlier?.image ? { previousImage: true } : {}),
    },
  });
  return {
    role: 'user',
    providerOptions: { limea: { runtimeImageContext: true } },
    content: earlier?.image
      ? [
          { type: 'text', text },
          {
            type: 'image',
            image: Buffer.from(earlier.image.data, 'base64'),
            mediaType: 'image/png',
          },
        ]
      : text,
  };
}

export function taskMemory() {
  let findings: Findings = { facts: [] };
  let earlier: Earlier | undefined;
  let views = 0,
    noFacts = 0,
    unchanged = false;
  function restart() {
    views = 0;
    noFacts = 0;
    unchanged = false;
    earlier = undefined;
  }
  return {
    reset() {
      restart();
      findings = { facts: [] };
    },
    restart,
    get browsing() {
      return views >= 3;
    },
    get review() {
      // Surface a model decision, never infer a completed task from a counter.
      return noFacts >= 3 || (unchanged && noFacts >= 2) || (views >= 3 && !findings.remaining);
    },
    get unchanged() {
      return unchanged;
    },
    // A detached text-only copy for a successful explicit release, never the live frame.
    summary(progress: Progress) {
      return add(findings, progress).next;
    },
    resume(progress: Progress) {
      findings = add(findings, progress).next;
      restart();
    },
    advance(
      name: ComputerTool,
      input: unknown,
      progress: Progress,
      before: Observation | undefined,
      after: Observation | undefined,
    ) {
      const { next, changed } = add(findings, before ? progress : {});
      findings = next;
      if (!after) {
        restart();
        return;
      }
      if (browsing(name, input)) {
        views++;
        noFacts = changed ? 0 : noFacts + 1;
      } else restart();
      unchanged =
        !!before &&
        (before.image && after.image
          ? before.image.data === after.image.data
          : !before.image && !after.image && before.text === after.text);
      if (changed) earlier = undefined;
      else if (before && !unchanged) {
        if (before.image && after.image) earlier = { image: before.image };
        else {
          const labels = oldLabels(before.text);
          earlier = labels ? { labels } : undefined;
        }
      }
    },
    message(live: Observation | undefined, messages: readonly ModelMessage[], driver: ModelDriver) {
      const history =
        live &&
        earlier &&
        (!earlier.image ||
          (live.image &&
            earlier.image.data !== live.image.data &&
            fits(earlier.image, live.image, messages, driver)))
          ? earlier
          : undefined;
      return memoryMessage(findings, history);
    },
  };
}
