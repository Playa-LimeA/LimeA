import { worldPack } from './pack-lock.ts';

// 第三版沿用前两版的全部脚本许可，保留旧包摘要供已安装的玩家继续使用。
export const supportedPacks = [
  worldPack,
  {
    version: 2,
    bytes: 81839802,
    sha256: '200720dda69c9fe20b40307a37dfa7bf5973a1f9a95d4228253e57bb2e246a0d',
    sites: 45,
    posts: 146,
    catalogSha256: '3b7de57ce65c6bc89d692bbcc2a7d5517b3747c975a5d65ef8a6d1b940e37ebb',
  },
  {
    version: 1,
    bytes: 38720862,
    sha256: '7e5b66dfa6c841609c4cd79a487da508ed9c27fbf6cccb100f025438fdb2ecf9',
    sites: 44,
    posts: 146,
    catalogSha256: '9972f7398d1c563a0e375bdb2555f4cca685b923605af5cf165e2b19c76e7ff9',
  },
] as const;
