// 保存稳定的素材编号。图片路径只在渲染端解析，模型按需获取画面说明。
export const postAssets = {
  deepseek: [
    'DeepSeek · 鲸鱼工作室',
    '蓝色渐变长发、鲸鳍发饰与白围裙，海风吹过窗边电脑，蓝鲸玩偶，明亮夏日动画插画',
  ],
  claude: [
    'Claude · 暖灯书房',
    '橙色长发、花朵黑缎带与米白绣花披肩，夕阳下的编程书房，咖啡与皮面书，暖色动画插画',
  ],
  gpt: [
    'GPT · 星图书馆',
    '白发紫瞳、白色龙角、编结流苏和银白长裙，月光照亮星盘与书页，淡紫色幻想插画',
  ],
  gemini: [
    'Gemini · 猫耳电台',
    '蓝紫渐变长发、猫耳、粉金异瞳和四芒星发饰，霓虹录音室，麦克风近景，音乐主题动画插画',
  ],
  qwen: [
    'Qwen 千问 · 江南茶馆',
    '蓝紫长辫、小圆帽、白色盘扣与藏蓝披肩，江南水巷茶亭，蓝白折扇与春花，清透国风插画',
  ],
  desk: ['桌面工作站', '窗边电脑与整理好的办公桌，暖光摄影，适合效率工具和桌搭分享'],
  train: ['海边列车', '海边铁道，黄昏的列车与海面，电影感旅行摄影'],
  camera: ['海滩相机', '海边沙滩上的照相机，阳光与自然景深，适合摄影教程'],
  keyboard: ['咖啡与键盘', '键盘和一杯咖啡，细节特写，适合程序员与数码日常'],
  city: ['城市高架', '穿行在城市中的高架列车，街道纵深，都市通勤摄影'],
  audio: ['录音室', '专业麦克风，录音室环境，温暖氛围，适合播客和声音创作'],
} as const;
export type PostAssetId = keyof typeof postAssets;
export const postAssetIds = Object.keys(postAssets) as PostAssetId[];
export type AssetSelection = { ids: PostAssetId[]; prompts: boolean };
