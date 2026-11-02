export type PluginDatabaseValue = null | string | number | bigint | Uint8Array;
export type PluginDatabaseRow = Record<string, PluginDatabaseValue>;
export interface PluginDatabaseMigration {
  /** 从 1000_initial 开始，数字部分严格递增；发布过的迁移不得修改。 */
  id: string;
  sql: string;
}
export interface PluginDatabaseOptions {
  /** 本插件内的数据库名称，由宿主分配路径。 */
  name: string;
  migrations: readonly PluginDatabaseMigration[];
  /** 首次接管旧存档：仅允许本插件数据目录内的 .sqlite 文件名，源文件保留。 */
  legacyFile?: string;
}
export interface PluginDatabaseStatement {
  sql: string;
  params?: readonly PluginDatabaseValue[];
  result?: 'run' | 'all' | 'get';
}
export interface PluginDatabaseRunResult {
  changes: number | bigint;
  lastInsertRowid: number | bigint;
}
export type PluginDatabaseResult =
  PluginDatabaseRunResult | PluginDatabaseRow[] | PluginDatabaseRow | null;
/** 所有操作在宿主数据库线程串行执行；关闭后的句柄不可继续使用。 */
export interface PluginDatabase {
  all(sql: string, params?: readonly PluginDatabaseValue[]): Promise<PluginDatabaseRow[]>;
  get(sql: string, params?: readonly PluginDatabaseValue[]): Promise<PluginDatabaseRow | null>;
  run(sql: string, params?: readonly PluginDatabaseValue[]): Promise<PluginDatabaseRunResult>;
  /** 批次在同一事务中执行；任何一步失败都会回滚。 */
  transaction(statements: readonly PluginDatabaseStatement[]): Promise<PluginDatabaseResult[]>;
  close(): Promise<void>;
}
export interface PluginStorage {
  openDatabase(options: PluginDatabaseOptions): Promise<PluginDatabase>;
}
