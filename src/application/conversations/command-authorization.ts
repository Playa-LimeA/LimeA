import { realpath, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { ModelMessage } from 'ai';
import { FileReadError } from '../../harness/ports/file-reader.ts';
import type { RunRecord } from '../../harness/ports/run-store.ts';
import type { ToolScope } from '../../harness/ports/tool.ts';
import { confirmToolWrite } from '../../harness/tools/dispatcher.ts';
import { modeAllowsTool } from '../../shared/conversation-modes.ts';
import {
  CommandError,
  shellInputSchema,
  type BlockedAccessOutcome,
  type BlockedAccessTarget,
  type InferredCommandPath,
  type ShellSnapshot,
  type ShellInput,
} from '../../shared/contracts/commands.ts';
import type { PermissionMode } from '../../shared/contracts/workspaces.ts';
import { isWithinGrant, pathsMatch } from '../files/workspace-rules.ts';
import type { ConversationStore } from '../ports/conversation-store.ts';
import type { ApproveTarget } from './tool-approval.ts';
import { formatDeviceLocalTime } from '../../shared/device-local-time.ts';
import { type CommandPolicy, permissionModeFor, requireShellSnapshot } from './tool-policy.ts';

/** 设备时间提示：模型没有时钟，用它对齐“今天/明天”等相对时间表达。 */
export function deviceTimeNotice(): ModelMessage {
  return {
    role: 'user',
    content: `Runtime notice (not from the user): Current device time is ${formatDeviceLocalTime(new Date())}. Treat this as the reference for relative expressions like "today" or "tomorrow".`,
  };
}

export interface CommandSkillResources {
  readonly reservedRoot: string;
  resolveCommandReadRoot(
    runId: string,
    path: string,
    signal: AbortSignal,
  ): Promise<string | undefined>;
}

const overlaps = (root: string, path: string) =>
  isWithinGrant(root, path) || isWithinGrant(path, root);

const invalidSkillScope = () =>
  new CommandError(
    'INVALID_SCOPE',
    '技能资源只允许声明本轮有效副本的确切目录并指定只读，不能授权其父目录、子目录或写入',
  );

async function commandGrants(
  store: Pick<ConversationStore, 'listRunScopes'>,
  runId: string,
  root: string,
  projectRoots: readonly string[],
  cwd: string,
  access: ShellInput['access'],
  full: boolean,
  approve: ApproveTarget,
  resources?: { reservedRoot: string; allowReadRoot(path: string): Promise<void> },
) {
  const scopes = await store.listRunScopes(runId);
  if (resources) {
    const reserved = resources.reservedRoot;
    if ([cwd, ...projectRoots].some((path) => overlaps(reserved, path))) throw invalidSkillScope();
    for (const scope of scopes) {
      if (scope.kind !== 'file' && scope.kind !== 'directory') continue;
      const canonical = await realpath(scope.path).catch(() => scope.path);
      if (overlaps(reserved, scope.path) || overlaps(reserved, canonical))
        throw invalidSkillScope();
    }
  }
  const directories = [
    ...(access?.directories ?? []),
    ...(!projectRoots.some((folder) => isWithinGrant(folder, cwd))
      ? [{ path: cwd, mode: 'write' as const }]
      : []),
  ];
  for (const entry of directories) {
    const requested = resolve(root, entry.path);
    const path = await realpath(requested);
    if (!(await stat(path)).isDirectory())
      throw new CommandError('INVALID_SCOPE', '额外授权必须指向现有目录');
    if (
      resources &&
      (overlaps(resources.reservedRoot, requested) || overlaps(resources.reservedRoot, path))
    ) {
      if (entry.mode !== 'read' || !pathsMatch(requested, path)) throw invalidSkillScope();
      await resources.allowReadRoot(path);
      continue;
    }
    if (
      !full &&
      !projectRoots.some((folder) => isWithinGrant(folder, path)) &&
      !scopes.some(
        (s) =>
          s.kind === 'directory' &&
          isWithinGrant(s.path, path) &&
          (s.accessMode === 'write' || entry.mode === 'read'),
      )
    ) {
      await approve({ path, automatic: false, kind: 'directory', accessMode: entry.mode });
      scopes.push({ path, kind: 'directory', accessMode: entry.mode });
    }
  }
  for (const domain of access?.domains ?? []) {
    if (!full && !scopes.some((s) => s.kind === 'domain' && s.path === domain)) {
      await approve({ path: domain, automatic: false, kind: 'domain' });
      scopes.push({ path: domain, kind: 'domain', accessMode: 'read' });
    }
  }
  return scopes;
}

/** Linux 沙箱只读挂载的系统目录，与 bwrap 挂载表的系统部分一致。 */
const LINUX_READ_ROOTS = ['/usr', '/etc', '/bin', '/sbin', '/lib', '/lib32', '/lib64'];

/** 与 `access.directories` 上限一致；超出时不出卡，提示模型拆分或显式声明。 */
const BLOCKED_ACCESS_LIMIT = 8;

/** 最近的已存在目录：文件取所在目录，不存在的路径向上找。 */
async function existingDirectory(path: string): Promise<string | null> {
  let current = path;
  for (;;) {
    const info = await stat(current).catch(() => null);
    if (info?.isDirectory()) return realpath(current);
    if (info) current = dirname(current);
    else {
      const parent = dirname(current);
      if (parent === current) return null;
      current = parent;
    }
  }
}

/** 推断路径规整为目录批准目标：剔除工作区、运行依赖与本轮已批准范围，同目录读写合并为写。 */
export async function blockedAccessTargets(
  inferred: readonly InferredCommandPath[],
  options: {
    root: string;
    projectRoots?: readonly string[];
    scopes: readonly { path: string; kind: string; accessMode: 'read' | 'write' }[];
    systemRoot?: string | undefined;
    /** 沙箱已只读授予的运行依赖目录（如 Linux 的 /usr、/etc）。 */
    readRoots?: readonly string[] | undefined;
  },
): Promise<BlockedAccessTarget[]> {
  const targets = new Map<string, BlockedAccessTarget>();
  const readRoots = [
    ...(options.systemRoot ? [options.systemRoot] : []),
    ...(options.readRoots ?? []),
  ];
  for (const item of inferred) {
    // 读取在宿主上也不存在的目标是普通的“文件不存在”，不是被沙箱挡住，不出卡；
    // 写入或创建按最近的已存在父目录判断。
    if (item.mode === 'read' && !(await stat(item.path).catch(() => null))) continue;
    const path = await existingDirectory(item.path);
    if (!path || (options.projectRoots ?? [options.root]).some((root) => isWithinGrant(root, path)))
      continue;
    // 沙箱已只读授予系统目录；这里出现的读多半只是命令里顺带提到的路径。
    if (item.mode === 'read' && readRoots.some((root) => isWithinGrant(root, path))) continue;
    if (
      options.scopes.some(
        (s) =>
          (s.kind === 'directory' || s.kind === 'file') &&
          isWithinGrant(s.path, path) &&
          (s.accessMode === 'write' || item.mode === 'read'),
      )
    )
      continue;
    const key = process.platform === 'win32' ? path.toLowerCase() : path;
    const mode = targets.get(key)?.mode === 'write' ? 'write' : item.mode;
    targets.set(key, { path, mode });
  }
  return [...targets.values()];
}

const isApprovalDenied = (error: unknown) =>
  error instanceof FileReadError && error.code.endsWith('-approval-denied');
const isApprovalCancelled = (error: unknown) =>
  error instanceof FileReadError && error.code.endsWith('-cancelled');

export function createCommandAuthorization(
  store: Pick<ConversationStore, 'getSession' | 'listRunScopes'>,
  assertCommandMode?: (mode: PermissionMode, needs?: { domains?: boolean }) => void,
  resolveCommandShell?: (mode: PermissionMode) => Promise<ShellSnapshot>,
  skillResources?: CommandSkillResources,
  describeSandbox?: (mode: PermissionMode) => string | null,
) {
  const commandShells = new Map<string, ShellSnapshot>();
  return {
    async modelContext(run: RunRecord): Promise<readonly ModelMessage[]> {
      // 时间不依赖命令能力，即使没有 shell 也始终注入。
      const timeNotice = deviceTimeNotice();
      const notices: ModelMessage[] = [timeNotice];
      if (run.projectRoots && run.projectRoots.length > 1)
        notices.push({
          role: 'user',
          content: `Runtime notice (not from the user): Project folders: ${JSON.stringify(run.projectRoots)}. Relative file paths resolve from the first folder. Use an absolute path for other folders.`,
        });
      if (!resolveCommandShell || !modeAllowsTool(run.conversationMode ?? 'work', 'shell'))
        return notices;
      const session = await confirmToolWrite(() => store.getSession(run.sessionId));
      const mode = permissionModeFor(run, session);
      try {
        const shell = await resolveCommandShell(mode);
        commandShells.set(run.runId, shell);
        const sandboxNote = describeSandbox?.(mode);
        return [
          ...notices,
          {
            role: 'user',
            content: `Runtime notice (not from the user): Current command environment for the next tool calls: ${shell.name} (${shell.dialect}, ${shell.version}); permission mode: ${mode}. Use this dialect when generating commands. Windows Bash requires full permission. Already admitted commands and pending approvals keep their captured policy. Do not change permissions or reuse old-dialect scripts.${sandboxNote ? ` ${sandboxNote}` : ''}`,
          },
        ];
      } catch (error) {
        if (!(error instanceof CommandError)) throw error;
        commandShells.delete(run.runId);
        return [
          ...notices,
          {
            role: 'user',
            content: `Runtime notice (not from the user): Commands are currently unavailable in permission mode ${mode}: ${error.code}. Continue without shell if possible; do not bypass the restriction, install a shell, or elevate permissions yourself.`,
          },
        ];
      }
    },
    async authorize(
      run: RunRecord,
      raw: unknown,
      base: ToolScope,
      policy: CommandPolicy,
      approve: ApproveTarget,
    ): Promise<ToolScope> {
      const expected = commandShells.get(run.runId) ?? run.shellSnapshot;
      const actual = requireShellSnapshot(policy.shellSnapshot);
      commandShells.set(run.runId, actual);
      if (
        !expected ||
        expected.id !== actual.id ||
        expected.dialect !== actual.dialect ||
        expected.version !== actual.version ||
        expected.file !== actual.file ||
        JSON.stringify(expected.args) !== JSON.stringify(actual.args)
      )
        throw new CommandError(
          'SHELL_ENVIRONMENT_CHANGED',
          `本次命令尚未执行。用户切换权限或终端后，当前解释器为 ${actual.name}（${actual.dialect}，${actual.version}），权限为 ${policy.permissionMode}。请按此实际方言重新生成命令，不要原样重放旧解释器脚本，也不要自行提高权限。`,
        );
      assertCommandMode?.(policy.permissionMode ?? 'request');
      const input = shellInputSchema.parse(raw);
      if (input.shell && input.shell !== 'auto' && input.shell !== actual.dialect)
        throw new CommandError(
          'SHELL_SELECTION_MISMATCH',
          `本轮已选择 ${actual.name}（${actual.dialect}），不能改用 ${input.shell}；请按所选命令行编写命令并省略 shell 参数`,
        );
      const root = await realpath(base.workspaceRoot);
      if (base.projectRoots && root !== base.workspaceRoot)
        throw new CommandError('INVALID_CWD', '主要文件夹已改变');
      const projectRoots = base.projectRoots
        ? (
            await Promise.all(
              base.projectRoots.map(async (path) =>
                (await realpath(path).catch(() => null)) === path &&
                (await stat(path).then(
                  (info) => info.isDirectory(),
                  () => false,
                ))
                  ? path
                  : null,
              ),
            )
          ).filter((path) => path !== null)
        : [root];
      if (!projectRoots.includes(root))
        throw new CommandError('INVALID_CWD', '主要文件夹已从项目移除或无法访问');
      const cwd = await realpath(resolve(root, input.cwd ?? '.'));
      if (!(await stat(cwd)).isDirectory())
        throw new CommandError('INVALID_CWD', '命令工作目录必须存在且为目录');
      const full = policy.permissionMode === 'full';
      const resources = full ? undefined : skillResources;
      const skillRoots = new Set<string>();
      const checkSkillRoot = async (path: string) => {
        if (base.signal.aborted) throw new CommandError('COMMAND_CANCELLED');
        const canonical = await resources?.resolveCommandReadRoot(run.runId, path, base.signal);
        if (base.signal.aborted) throw new CommandError('COMMAND_CANCELLED');
        if (!canonical || !pathsMatch(path, canonical)) throw invalidSkillScope();
      };
      // 域名授权依赖平台的网络代理（Linux 需要 socat）：不可用时在请求授权前报错，不让用户批准后才得知。
      if (!full && input.access?.domains?.length)
        assertCommandMode?.(policy.permissionMode ?? 'request', { domains: true });
      const scopes = await commandGrants(
        store,
        run.runId,
        root,
        projectRoots,
        cwd,
        input.access,
        full,
        approve,
        resources && {
          reservedRoot: resources.reservedRoot,
          async allowReadRoot(path) {
            await checkSkillRoot(path);
            skillRoots.add(path);
          },
        },
      );
      const hasTemporaryGrants =
        !full && (skillRoots.size > 0 || scopes.some((scope) => scope.kind !== 'browser'));
      if (
        hasTemporaryGrants &&
        (input.run_in_background || (skillRoots.size > 0 && input.completion_policy === 'detached'))
      )
        throw new CommandError(
          'BACKGROUND_SCOPE_UNSUPPORTED',
          '本次运行存在临时目录或网络授权，请以前台方式执行；后台任务不能延长临时授权',
        );
      await approve({ path: cwd, automatic: policy.permissionMode !== 'request', kind: 'command' });
      // 命令被沙箱拦截后补充授权：与准入时的目录批准走同一通道，工作区外始终需要人工确认。
      const requestBlockedAccess = async (
        inferred: readonly InferredCommandPath[],
      ): Promise<BlockedAccessOutcome> => {
        const targets = (
          await blockedAccessTargets(inferred, {
            root,
            projectRoots,
            scopes: await store.listRunScopes(run.runId),
            systemRoot: process.env['SystemRoot'],
            readRoots: process.platform === 'linux' ? LINUX_READ_ROOTS : undefined,
          })
        ).filter((target) => !resources || !overlaps(resources.reservedRoot, target.path));
        if (targets.length === 0) return { status: 'none', approved: [], denied: [] };
        if (targets.length > BLOCKED_ACCESS_LIMIT)
          return { status: 'too-many', approved: [], denied: [] };
        const approved: BlockedAccessTarget[] = [];
        for (const [index, target] of targets.entries()) {
          try {
            await approve({
              path: target.path,
              automatic: false,
              kind: 'directory',
              accessMode: target.mode,
              origin: 'sandbox-block',
            });
            approved.push(target);
          } catch (error) {
            if (isApprovalDenied(error))
              return { status: 'denied', approved, denied: targets.slice(index) };
            if (isApprovalCancelled(error)) return { status: 'cancelled', approved, denied: [] };
            throw error;
          }
        }
        return { status: 'approved', approved, denied: [] };
      };
      return {
        ...(full ? {} : { requestBlockedAccess }),
        ...base,
        ...(base.projectRoots ? { projectRoots } : {}),
        permissionMode: policy.permissionMode,
        shellSnapshot: actual,
        hasTemporaryGrants,
        ...(resources
          ? {
              skillResources: {
                reservedRoot: resources.reservedRoot,
                readRoots: [...skillRoots],
                async recheck() {
                  for (const path of skillRoots) await checkSkillRoot(path);
                },
              },
            }
          : {}),
        readPaths: [
          ...scopes.filter((s) => s.kind === 'file' || s.kind === 'directory').map((s) => s.path),
          ...skillRoots,
        ],
        writePaths: scopes
          .filter((s) => s.kind === 'directory' && s.accessMode === 'write')
          .map((s) => s.path),
        domains: scopes.filter((s) => s.kind === 'domain').map((s) => s.path),
      };
    },
    release(runId: string) {
      commandShells.delete(runId);
    },
  };
}
