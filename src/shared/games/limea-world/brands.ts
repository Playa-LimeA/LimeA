export const channelNames = { forum: '百渡贴吧', video: 'Blibili' } as const;
export const rivalLabels = { rivalA: '软件公司', rivalB: '内容公司' } as const;
export const platformBrands = [
  channelNames.video,
  '抖映',
  '小红薯',
  '知呼',
  channelNames.forum,
] as const;

export const publicAuthors = {
  press: '商业记者',
  blogA: '测评博主',
  blogB: '视频博主',
  buyer: '个人买家',
  teams: '团队采购',
  fans: '内容受众',
} as const;
