export const zhPluginDetail = {
  breadcrumb: '插件导航',
  open: '打开插件',
  manage: '管理',
  enable: '启用插件',
  disable: '停用插件',
  enableHint: '启用插件后，可使用它的专属页面。',
  localPlugin: '已安装插件',
  townResidents: '入住角色',
  townResidentsHint: '入住后，角色会按自己的作息在小镇生活。你可以随时取消入住。',
  townResidentsSearch: '搜索角色',
  townResidentsLoading: '正在读取入住名单…',
  townResidentsNoCharacters: '角色库里还没有可入住的角色。',
  townResidentsNoMatches: '没有匹配的角色。',
  townResidentsSave: '保存入住名单',
  townResidentsSaved: '入住名单已保存。',
  townResidentsLoadFailed: '暂时无法读取入住名单，请重试。',
  townResidentsSaveFailed: '入住名单未能保存，请重试。',
  townResidentsConflict: '入住名单已在其他地方更新，请按当前名单重新选择。',
  townResidentsRetry: '重新读取',
  access: '数据访问权限',
  githubScope:
    '读取和修改已授权仓库，处理议题、拉取请求、发布和自动化运行。操作确认跟随当前会话的权限设置。',
  gmailScope:
    '搜索和阅读邮件、创建草稿、发送邮件、整理标签及移入回收站。操作确认跟随当前会话的权限设置。',
  todoistScope:
    '读取和筛选任务、项目、分区、标签与评论，创建、修改、完成、重开或删除任务及新建项目与评论。操作确认跟随当前会话的权限设置。',
  dida365Scope:
    '读取滴答清单中的清单与任务（含收集箱），创建、修改、完成或删除任务以及管理清单。操作确认跟随当前会话的权限设置。',
  baiduNetdiskScope:
    '浏览和搜索百度网盘授权目录（个人应用默认位于 /apps/<应用名>/）、查看容量配额与文件元数据，并新建文件夹、重命名、移动、复制或删除文件。操作确认跟随当前会话的权限设置。',
  readScope: '读取你在 Notion 中共享的页面：搜索页面标题、读取页面属性和内容块。不会写入内容。',
  writeScope:
    '读取你授权的 Notion 工作区成员及共享的页面、数据库、视图和评论，并可修改共享内容；操作权限跟随当前会话设置。实际范围取决于 Notion 集成授权。',
  allowed: '已允许使用当前连接',
  notAllowed: '尚未允许使用当前连接',
  allow: '允许插件使用',
  revoke: '撤销插件权限',
  accessFailed: '权限变更未完成，请重试。',
  accessHint:
    '此权限由 LimeA 管理。新增权限从下一次发送消息开始生效；插件更新、停用或重新安装后，需要重新允许。',
  tools: '模型工具',
  toolsHint:
    '写工具在「请求审批」档位逐次确认；「自动审批」与「完全访问」档位下自动放行。只读与写插件自身数据的工具不弹确认。',
  accessRead: '只读',
  accessWrite: '写外部服务',
  accessLocal: '写插件自身数据',
  accessUnknown: '未声明写入级别',
  connectionRequired: '需要连接账号并允许读取',
  writeConnectionRequired: '需要连接账号并允许读取和修改',
  unknownWrites: '等待核对的写入',
  unknownWorkspace: '原工作区未知',
  unknownWritesHint:
    '这些请求可能已经在对应账号 生效。请先核对完整请求和实际结果；重新发送可能创建重复内容。',
  unknownWritesRequest: '需要核对的完整写入请求',
  unknownWritesResolve: '已核对，允许重新审批',
  unknownWritesError: '无法读取或更新待核对请求，请稍后重试。',
};
export const enPluginDetail: Record<keyof typeof zhPluginDetail, string> = {
  breadcrumb: 'Plugin navigation',
  open: 'Open plugin',
  manage: 'Manage',
  enable: 'Enable plugin',
  disable: 'Disable plugin',
  enableHint: 'Enable this plugin to use its page.',
  localPlugin: 'Installed plugin',
  townResidents: 'Town residents',
  townResidentsHint: 'Residents follow their own routine in town. You can remove them at any time.',
  townResidentsSearch: 'Search characters',
  townResidentsLoading: 'Loading residents…',
  townResidentsNoCharacters: 'Your library has no characters who can move in.',
  townResidentsNoMatches: 'No matching characters.',
  townResidentsSave: 'Save residents',
  townResidentsSaved: 'Resident list saved.',
  townResidentsLoadFailed: 'Could not load the resident list. Try again.',
  townResidentsSaveFailed: 'Could not save the resident list. Try again.',
  townResidentsConflict:
    'The list changed elsewhere. Make your selections again from the current list.',
  townResidentsRetry: 'Reload',
  access: 'Data access',
  githubScope:
    'Read and change authorized repositories, issues, pull requests, releases and workflow runs. Approvals follow the conversation permission mode.',
  gmailScope:
    'Search and read mail, create drafts, send messages, change labels and move messages to Trash. The conversation permission mode controls approvals.',
  todoistScope:
    'Read and filter tasks, projects, sections, labels and comments, and create, update, complete, reopen or delete tasks as well as add projects and comments. Approvals follow the conversation permission mode.',
  dida365Scope:
    'Read Dida365 lists and tasks (including Inbox), and create, update, complete or delete tasks as well as manage lists. Approvals follow the conversation permission mode.',
  baiduNetdiskScope:
    'Browse and search your authorized Baidu Netdisk directory (personal apps default to /apps/<app>/), view quota and file metadata, and create folders, rename, move, copy or delete files. Approvals follow the conversation permission mode.',
  readScope:
    'Read pages shared in Notion: search page titles, read properties and content blocks. Does not write content.',
  writeScope:
    'Read authorized workspace members and shared pages, databases, views and comments, and modify shared content. Operations follow the current conversation permissions; actual access depends on Notion authorization.',
  allowed: 'Allowed to use this connection',
  notAllowed: 'Not allowed to use this connection',
  allow: 'Allow plugin access',
  revoke: 'Revoke plugin access',
  accessFailed: 'Could not update access. Try again.',
  accessHint:
    'LimeA manages this permission. New access applies to your next message. Updating, disabling or reinstalling the plugin requires a new grant.',
  tools: 'Model tools',
  toolsHint:
    'Write tools are confirmed per call in Request approval mode; Auto and Full access run them without a prompt. Read-only and plugin-local writes never prompt.',
  accessRead: 'Read only',
  accessWrite: 'Writes external services',
  accessLocal: 'Writes plugin data',
  accessUnknown: 'Write level not declared',
  connectionRequired: 'Requires a connected account and read access',
  writeConnectionRequired: 'Requires a connected account and read and write access',
  unknownWrites: 'Writes requiring review',
  unknownWorkspace: 'Original workspace unknown',
  unknownWritesHint:
    'These requests may have already taken effect in the connected account. Review the full request and actual result before allowing another attempt; resending may create duplicates.',
  unknownWritesRequest: 'Complete write request requiring review',
  unknownWritesResolve: 'Reviewed, allow a new approval',
  unknownWritesError: 'Could not load or update requests requiring review. Try again.',
};
