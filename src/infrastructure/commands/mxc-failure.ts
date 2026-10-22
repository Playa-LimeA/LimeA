import { z } from 'zod';

export const mxcFailureSchema = z
  .object({
    stage: z.enum(['runtime', 'proxy', 'probe', 'spawn', 'execution', 'cleanup']),
    category: z.string().regex(/^[a-zA-Z_]{1,64}$/),
    operation: z
      .string()
      .regex(/^[a-zA-Z][a-zA-Z0-9_.]{0,127}$/)
      .optional(),
    nativeCode: z
      .string()
      .regex(/^(?:0x[0-9a-fA-F]{1,16}|-?\d{1,20})$/)
      .optional(),
    ffiStatus: z.number().int().optional(),
  })
  .strict();
export type MxcFailure = z.infer<typeof mxcFailureSchema>;

/** 只复制公开的结构化字段；异常正文、堆栈和自由格式 details 可能含代理密码。 */
export function mxcFailure(error: unknown, stage: MxcFailure['stage']): MxcFailure {
  const value =
    error instanceof Error
      ? (error as Error & {
          code?: unknown;
          syscall?: unknown;
          operation?: unknown;
          nativeCode?: unknown;
          details?: { ffiStatus?: unknown };
        })
      : undefined;
  const result: MxcFailure = { stage, category: 'SANDBOX_EXECUTION_FAILED' };
  if (typeof value?.code === 'string' && /^[a-zA-Z_]{1,64}$/.test(value.code))
    result.category = value.code;
  if (
    typeof value?.operation === 'string' &&
    /^[a-zA-Z][a-zA-Z0-9_.]{0,127}$/.test(value.operation)
  )
    result.operation = value.operation;
  // Node 的代理初始化错误以 syscall 标识绑定或文件操作；只保留固定名称。
  if (
    stage === 'proxy' &&
    !result.operation &&
    typeof value?.syscall === 'string' &&
    ['listen', 'bind', 'connect', 'open', 'read', 'write', 'rename', 'mkdir', 'stat'].includes(
      value.syscall,
    )
  )
    result.operation = value.syscall;
  if (
    typeof value?.nativeCode === 'string' &&
    /^(?:0x[0-9a-fA-F]{1,16}|-?\d{1,20})$/.test(value.nativeCode)
  )
    result.nativeCode = value.nativeCode;
  if (
    typeof value?.details?.ffiStatus === 'number' &&
    Number.isSafeInteger(value.details.ffiStatus)
  )
    result.ffiStatus = value.details.ffiStatus;
  // 固定 SDK 的 BaseContainer 还把部分系统错误放在正文里，仅提取已知 API 名与数字供诊断。
  // 这些提取结果不用于断言未启动、清理完成或扩大权限。
  if (value?.name === 'MxcError') {
    result.nativeCode ??= /\b(?:WIN32_ERROR|HRESULT)\((0x[0-9a-fA-F]{1,16}|\d{1,10})\)/.exec(
      value.message,
    )?.[1];
    result.operation ??=
      /\b(CreateProcessW|AssignProcessToJobObject|ResumeThread)(?:\([A-Z_]+\))? failed\b/.exec(
        value.message,
      )?.[1];
  }
  return mxcFailureSchema.parse(result);
}

export function mxcFailureDescription(value: MxcFailure | undefined): string {
  return value
    ? `（阶段 ${value.stage}，类别 ${value.category}${value.operation ? `，${value.operation}` : ''}${value.nativeCode ? `，系统错误 ${value.nativeCode}` : ''}）`
    : '';
}
