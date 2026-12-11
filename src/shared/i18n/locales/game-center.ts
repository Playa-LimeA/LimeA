export const gameCenterZh = {
  launch: '游戏中心',
  launchHint: '在新窗口打开游戏中心',
  launchFailed: '游戏中心打开失败，请重试',
  title: '游戏中心',
  windowTitle: 'LimeA 游戏中心',
  home: '主屏幕',
  back: '返回主屏幕',
  homeIndicator: '返回主屏幕',
  pagesLabel: '主屏幕页面',
  pageDot: '第 {{page}} 页，共 {{total}} 页',
  dockLabel: '程序坞',
  recentLabel: '最近打开',
  widgets: {
    continueTitle: '继续游戏',
    continueEmpty: '还没有进行中的对局',
    continueHint: '开一局之后，可以从这里回到上次的进度。',
    companionsTitle: '一起玩过',
    companionsEmpty: '还没有和角色一起玩过',
  },
  comingSoon: '即将推出',
  comingSoonBody: '这款游戏正在制作，完成后可以在这里开局。',
  settings: {
    name: '设置',
    wallpaper: '墙纸',
    wallpaperCurrent: '当前墙纸',
    wallpaperChoose: '选择墙纸',
    wallpaperNote: '每张墙纸都有浅色和深色两版，跟随 LimeA 的外观主题切换。',
  },
  wallpapers: {
    lime: '青柠',
    dusk: '暮色',
    tide: '潮汐',
    mist: '晨雾',
    ember: '余烬',
    graphite: '石墨',
  },
  games: {
    'bluff-tavern': {
      name: '吹牛酒馆',
      description: '和角色们围坐一桌，出牌时真真假假，看谁先被识破。',
    },
    'estate-tycoon': {
      name: '地产大亨',
      description: '掷骰、买地、盖房、谈交易，和角色们一起经营到最后。',
    },
    'mystery-script': {
      name: '剧本杀',
      description: '每个人都有自己的秘密。搜证、讨论、投票，找出真相。',
    },
  },
};

export const gameCenterEn = {
  launch: 'Game Center',
  launchHint: 'Open Game Center in a new window',
  launchFailed: "Couldn't open Game Center. Try again.",
  title: 'Game Center',
  windowTitle: 'LimeA Game Center',
  home: 'Home',
  back: 'Back to Home Screen',
  homeIndicator: 'Back to Home Screen',
  pagesLabel: 'Home Screen pages',
  pageDot: 'Page {{page}} of {{total}}',
  dockLabel: 'Dock',
  recentLabel: 'Recently opened',
  widgets: {
    continueTitle: 'Continue',
    continueEmpty: 'No games in progress',
    continueHint: 'Once you start a game, you can pick it back up from here.',
    companionsTitle: 'Played with',
    companionsEmpty: "You haven't played with a character yet",
  },
  comingSoon: 'Coming soon',
  comingSoonBody: 'This game is in the works. When it is ready, you can start a game here.',
  settings: {
    name: 'Settings',
    wallpaper: 'Wallpaper',
    wallpaperCurrent: 'Current wallpaper',
    wallpaperChoose: 'Choose a wallpaper',
    wallpaperNote: "Each wallpaper has a light and a dark version that follow LimeA's appearance.",
  },
  wallpapers: {
    lime: 'Lime',
    dusk: 'Dusk',
    tide: 'Tide',
    mist: 'Mist',
    ember: 'Ember',
    graphite: 'Graphite',
  },
  games: {
    'bluff-tavern': {
      name: 'Bluff Tavern',
      description:
        'Sit at the table with your characters, play cards true or false, and see who gets caught first.',
    },
    'estate-tycoon': {
      name: 'Estate Tycoon',
      description:
        'Roll, buy land, build, and strike deals with your characters until one is left standing.',
    },
    'mystery-script': {
      name: 'Mystery Script',
      description:
        'Everyone has a secret. Search for clues, talk it through, vote, and find the truth.',
    },
  },
} satisfies typeof gameCenterZh;
