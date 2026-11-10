import type {
  CommandRecord,
  CommandSettings,
  ShellSnapshot,
} from '../../shared/contracts/commands.ts';

/** 本机命令解释器目录：发现、缓存、偏好选择，以及按权限档位解析本轮解释器。 */
export interface ShellCatalog {
  settings(force?: boolean): Promise<CommandSettings>;
  refresh(): Promise<void>;
  /** 读取缓存后在后台复查；复查失败保留最近成功结果。 */
  start(): Promise<void>;
  forMode(mode: CommandRecord['permissionMode']): Promise<ShellSnapshot>;
  select(selected: string): Promise<CommandSettings>;
  resolve(
    override?: 'auto' | 'bash' | 'pwsh' | 'cmd',
    runSnapshot?: ShellSnapshot,
  ): Promise<ShellSnapshot>;
}
