import { worldPack } from './pack-lock.ts';

// 首版站点和脚本均保留在第二版中。保留摘要，让已装用户可以自行选择升级时间。
export const supportedPacks = [
  worldPack,
  {
    version: 1,
    bytes: 38720862,
    sha256: '7e5b66dfa6c841609c4cd79a487da508ed9c27fbf6cccb100f025438fdb2ecf9',
    sites: 44,
    posts: 146,
  },
] as const;
