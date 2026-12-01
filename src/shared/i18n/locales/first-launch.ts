export const firstLaunchZh = {
  welcomeTagline: '让 AI 不止于智能，更在于陪伴。',
  welcomeTaglineSecondary: 'More than intelligent — here to keep you company.',
  start: '配置基础项',
  stepLabel: '第 {{current}} 站，共 {{total}} 站',
  steps: {
    departure: '出发',
    profile: '关于你',
    interface: '界面',
    work: '工作方式',
    memory: '记忆',
  },
  stepHints: {
    profile: '填写的昵称和称呼会随模型请求发送，留空则不发送。',
    interface: '选择界面语言和模型工作过程的展示方式。',
    work: '新会话默认使用的权限档位，以及角色商店和插件市场的下载来源。',
    memory: '开启后，LimeA 会从对话中整理长期偏好。',
  },
  interfaceLanguage: '界面语言',
  interfaceLanguageHint: '菜单、按钮和提示使用的语言，与回复语言分开设置。',
  backendPending: '本地服务启动后即可设置这一项。',
  backendUnavailable: '本地服务暂不可用，这一项将沿用当前设置，可稍后在设置中修改。',
  memoryNoModels: '还没有配置模型。可以先保持关闭，配置模型后在「设置 → 记忆」开启。',
  memoryModelRequired: '开启记忆需要选择整理模型。',
  memoryModelChanged: '所选整理模型已不可用，请重新选择或保持关闭。',
  memoryConflict: '记忆设置已在别处更新，已读取最新设置，请确认后再完成。',
  avatarExpired: '头像选择已失效，请重新选择。',
  invalidInput: '有内容不符合要求，请检查后重试。',
  rereadState: '正在处理另一项首次配置操作，请稍后重试。',
  closed: 'LimeA 正在退出，无法保存首次配置。',
  stateWriteFailed: '无法保存首次配置状态，请重试。',
  saveFailed: '保存失败，请重试。已保存的项目会保留。',
  opening: '正在打开工作区…',
  skip: '跳过',
  back: '上一步',
  next: '下一步',
  complete: '完成',
  completing: '正在保存…',
};

type FirstLaunchCopy = {
  [Key in keyof typeof firstLaunchZh]: (typeof firstLaunchZh)[Key] extends string
    ? string
    : Record<keyof (typeof firstLaunchZh)[Key], string>;
};

export const firstLaunchEn: FirstLaunchCopy = {
  welcomeTagline: 'More than intelligent — here to keep you company.',
  welcomeTaglineSecondary: '让 AI 不止于智能，更在于陪伴。',
  start: 'Set up basics',
  stepLabel: 'Stop {{current}} of {{total}}',
  steps: {
    departure: 'Depart',
    profile: 'About you',
    interface: 'Interface',
    work: 'How LimeA works',
    memory: 'Memory',
  },
  stepHints: {
    profile:
      'Your nickname and preferred form of address are sent with model requests. Empty fields are not sent.',
    interface: 'Choose the interface language and how model work is shown.',
    work: 'The permission mode new sessions start with, and where the character store and plugin market download from.',
    memory: 'When on, LimeA organizes long-term preferences from your conversations.',
  },
  interfaceLanguage: 'Interface language',
  interfaceLanguageHint:
    'Language for menus, buttons and messages. Reply language is set separately.',
  backendPending: 'Available once the local service has started.',
  backendUnavailable:
    'The local service is unavailable. This keeps its current value and can be changed later in Settings.',
  memoryNoModels:
    'No models are configured yet. Keep memory off for now and turn it on in Settings → Memory after adding a model.',
  memoryModelRequired: 'Choose an organization model to turn on memory.',
  memoryModelChanged:
    'The selected organization model is no longer available. Choose another or keep memory off.',
  memoryConflict:
    'Memory settings were changed elsewhere. The latest settings are loaded; review them and finish again.',
  avatarExpired: 'The avatar selection expired. Choose the image again.',
  invalidInput: 'Some values are not valid. Check them and try again.',
  rereadState: 'Another setup action is in progress. Try again in a moment.',
  closed: 'LimeA is quitting and cannot save the setup.',
  stateWriteFailed: 'Unable to save the setup state. Try again.',
  saveFailed: 'Saving failed. Try again; items already saved are kept.',
  opening: 'Opening your workspace…',
  skip: 'Skip',
  back: 'Back',
  next: 'Next',
  complete: 'Finish',
  completing: 'Saving…',
};
