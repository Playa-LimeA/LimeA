// 'UP' 使用视频作者的名字和头像。时间按相对于页面的分钟数排列，与游戏天数无关。
export type Message = readonly [name: string, minutesAgo: number, likes: number, text: string];
export type Thread = readonly [...Message, replies?: readonly Message[]];
export type Discussions = Readonly<Record<string, readonly Thread[]>>;
