# 插件托管数据库

接口版本 5 提供 `context.storage.openDatabase()`。连接由 LimeA 的独立数据库线程持有，插件只得到异步接口；继续使用现有 `node:sqlite` 和 Umzug，不要求插件携带原生数据库依赖。版本 1–4 继续兼容，需要托管存储的新插件应声明版本 5，避免被旧宿主错误识别为兼容。

## 归属与注册

每个插件使用固定、可移植的标识，例如 `games.shark`。数据库位于 `storage/plugin-data/<插件标识>/databases/<数据库名称>.sqlite`。同一插件可以打开多个名称不同的数据库。两个插件都可使用名为 `game` 的库、相同表名和相同迁移编号，它们的文件和账本彼此独立。

```ts
const db = await context.storage.openDatabase({
  name: 'game',
  migrations: [
    {
      id: '1000_initial',
      sql: 'CREATE TABLE scores (player TEXT PRIMARY KEY, points INTEGER NOT NULL);',
    },
    {
      id: '1001_streak',
      sql: 'ALTER TABLE scores ADD COLUMN streak INTEGER NOT NULL DEFAULT 0;',
    },
  ],
});

await db.run('INSERT INTO scores(player, points) VALUES(?, ?)', ['player', 1]);
const score = await db.get('SELECT * FROM scores WHERE player=?', ['player']);
```

数据库内记录插件标识和数据库名称。将其他插件的数据库文件复制过来，不会自动重新认领。名称不能是路径；目录链接、数据库硬链接及链接侧文件会被拒绝。相同注册在同次启用期间复用连接，不同迁移声明不能重复占用同名连接。

这是托管接口的归属与一致性约束，不是对可信插件代码的系统沙箱。插件仍可按现有权限边界使用自己的文件或外部服务。

## 迁移与升级

- 每个数据库的第一条迁移必须是 `1000_…`，后续数字严格递增。编号由作者随插件包提供，不受用户安装顺序影响，也不占用主程序迁移编号。
- 已执行迁移按编号和内容摘要校验。不能修改、删除或倒排历史；新版本只追加。降级到缺少已执行迁移的代码会拒绝开库。
- 启用时才开库和迁移，安装包下载、导入不执行插件代码。迁移成功后插件再注册命令。
- 已有库升级前，在同目录的 `backups` 子目录生成经过完整性检查的独立备份。备份失败则不执行升级；待执行迁移及账本在一个事务中提交，失败时整体回滚。
- 新库完整初始化成功后才发布到正式文件名。升级失败仅让这个插件不可用，不阻止其他插件或主会话库启动。
- 插件不能通过托管接口修改 `_limea_` 保留表、接入其他库或自行提交宿主事务；连接一致性设置由宿主管理。迁移可用 `PRAGMA defer_foreign_keys=ON` 重建有外键的表，最终仍必须通过关联检查。

普通“导入插件”拒绝已有插件标识，包括同版本重复导入。升级必须从对应插件的“从目录升级”入口，或插件市场的“更新”入口发起。目标标识必须一致，新内容必须提高版本号；已安装的完全相同产物可在明确升级路径中作为无操作返回。更新沿用重启生效流程，数据目录不随安装目录替换。

## 读写与生命周期

`all`、`get`、`run` 每次接受一条语句及位置参数。`transaction` 接受语句数组，每项可通过 `result: 'run' | 'get' | 'all'` 选择结果形式；任一步失败则整个批次回滚。不要发送手写的 BEGIN/COMMIT。多个异步调用的“先读再写”不会自动组成事务，插件应使用条件更新、批次事务或明确的业务串行队列。

```ts
await db.transaction([
  { sql: 'UPDATE scores SET points=points+1 WHERE player=?', params: ['player'] },
  { sql: 'SELECT * FROM scores WHERE player=?', params: ['player'], result: 'get' },
]);
```

停用、卸载、退出或加载失败时宿主关闭连接，旧句柄立即失效。线程中断后不会自动重放写入；响应丢失时插件应使用操作编号重新核对已保存结果。会话和模型工具执行记录仍由主库管理，插件业务状态由自己的库管理，不能假定跨库写入是同一个事务。

更新、停用、卸载默认保留数据及备份。重新安装相同固定标识视为同一插件，可恢复旧存档；固定标识不是作者签名，安装和升级仍沿用用户信任插件代码的边界。

## 旧存档接管

已经自己开库的插件可在注册中声明 `legacyFile: 'rounds.sqlite'`。只接管自身数据目录内没有宿主归属标记的普通 SQLite 文件，使用数据库备份接口复制一致快照，包含已提交的预写日志内容。随后执行1000起的迁移并发布托管库。

原文件保留，接管失败不会改写它；托管库一旦存在，之后只打开托管库，不会再次导入旧进度。鲨鱼0.2.0采用此方式将旧 `rounds.sqlite` 迁入 `databases/rounds.sqlite`，保留危险牙齿、已按牙齿和会话归属。

## 验证

- `pnpm test:plugin-storage`：真实线程、隔离、归属、事务回滚、升级备份、历史校验、旧存档接管和插件生命周期。
- `pnpm test:plugins:electron`：真实桌面后台打开托管库，验证面板动作和重启回放。
- `pnpm test:plugin-market`：安装和明确更新入口的状态与重复标识检查。
