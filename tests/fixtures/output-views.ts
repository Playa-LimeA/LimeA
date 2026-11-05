import type { OutputView } from '../../src/shared/contracts/output-view.ts';

export const outputViews = [
  {
    v: 1,
    type: 'image-list',
    title: '一起玩的小游戏',
    items: [
      {
        title: '你画我猜',
        description: '轮流画画和猜词，画得抽象也能玩得开心。',
        image: { url: 'https://images.limea.test/output-view.png', alt: '你画我猜图标' },
        source: { label: '插件仓库', url: 'https://github.com/Playa-LimeA/LimeA-Plugins' },
      },
      { title: '五子棋', description: '一起下棋、聊聊局势，再复盘刚才的一手。' },
      {
        title: '暂时不可用的图片',
        description: '图片失败时，介绍和来源仍然可读。',
        image: { url: 'https://images.limea.test/missing.png', alt: '失效图片' },
      },
    ],
  },
  {
    v: 1,
    type: 'timeline',
    title: '从基础到完成自己的作品',
    items: [
      {
        label: '第一阶段',
        title: '掌握基础',
        description: '理解类型、函数与模块，完成几个小练习。',
      },
      {
        label: '第二阶段',
        title: '动手实践',
        description: '选择一个小功能，从设计到实现，边做边验证。',
      },
      {
        label: '持续学习',
        title: '复盘与改进',
        description: '记录问题、查阅文档，逐步提高作品质量。',
      },
    ],
  },
  {
    v: 1,
    type: 'distribution',
    title: '每日学习安排',
    unit: '分钟',
    items: [
      { label: '数学', value: 120 },
      { label: '英语', value: 30 },
      { label: '编程', value: 45 },
      { label: '物理与电子', value: 30 },
      { label: '复盘', value: 15 },
    ],
    caption: '这是示例安排，可以根据实际完成情况调整。',
  },
] as const satisfies readonly OutputView[];

export function outputFence(view: unknown): string {
  return '```limea-view\n' + JSON.stringify(view, null, 2) + '\n```';
}
