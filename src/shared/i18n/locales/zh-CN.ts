export const zhCN = {
  startup: {
    stage: '第一阶段 · 启动地基',
    ready: '桌面宿主已启动',
    connecting: '正在连接桌面宿主…',
    quitting: '正在退出…',
    quittingDescription: '正在清理资源，请稍候。',
    connectionFailed: '桌面连接失败',
    description: '窗口、进程通信和默认界面已经连接。接下来逐步构建工作界面与后台能力。',
    footnote: '当前为启动验证页，正式工作界面将在下一阶段实现。',
    application: '应用',
  },
  recovery: {
    title: '界面加载失败',
    reload: '重新加载',
  },
  errors: {
    startupTitle: 'LimeA 启动失败',
    userDataPath: 'LIMEA_USER_DATA_DIR 必须是绝对路径',
    requestSource: '请求来源不是应用主界面',
    bridgeMissing: '桌面桥接未加载，请重启 LimeA',
    hostDisposed: '界面宿主已关闭',
    containerMissing: '缺少界面挂载节点',
  },
  language: {
    label: '界面语言',
  },
} as const;

export type TranslationShape<T> = {
  [Key in keyof T]: T[Key] extends string ? string : TranslationShape<T[Key]>;
};
