import pointer from './assets/shop/star-pointer.svg';
import paw from './assets/shop/paw.svg';
import reel from './assets/shop/silver-wolf-cursor.webp';
import normal from './assets/shop/normal.gif';
import busy from './assets/shop/busy.gif';
import link from './assets/shop/link.gif';
import sheet from './assets/shop/cursor-sheet.png';
import flight from './assets/shop/silver-wolf.png';
import beans from './assets/shop/beans.png';
import run from './assets/shop/run.png';
import wings from './assets/shop/wings.png';
import handheld from './assets/shop/console.png';
import slice from './assets/shop/slice.png';
import petdock from './assets/shop/petdock.png';

// Public previews only. Keep the URL separate from display names and product categories.
export const products = [
  {
    path: 'products/silver-wolf-cursor',
    category: '动态指针',
    kind: 'cursor',
    name: '银狼 LV.999 指针',
    priceLabel: '¥5.99',
    icon: pointer,
    intro: '17 种指针，17 个专属动作。',
    description: '你在等程序响应，银狼在吹泡泡。先看一遍整套演示，再挑个动作仔细瞧瞧。',
    reel: {
      label: '整套演示',
      src: reel,
      poster: true,
      alt: '银狼 LV.999 指针整套演示，包含键盘连击、忙里吹泡泡、送你一颗心和 17 款总览',
    },
    featured: [normal, busy, link],
    frames: [
      { label: '正常选择', src: normal, alt: '箭头旁的像素银狼正在打掌机' },
      { label: '忙碌', src: busy, alt: '银狼吹着泡泡糖，旁边的彩色光圈正在转动' },
      { label: '链接选择', src: link, alt: '银狼身边的箭头换成了像素小手' },
    ],
    guide: { label: '全套一览', src: sheet, alt: '银狼 LV.999 全套 17 款 Windows 动态指针图鉴' },
    tool: '我的指针小屋',
    format: '.paw',
    steps: [
      '解压后安装并打开「我的指针小屋」。已经安装过就直接打开。',
      '点「激活全套」，选择银狼的 .paw 文件，或把文件直接拖进小屋。',
      '输入配套激活码，点「激活并导入」。再点银狼的角色卡，应用整套指针。',
    ],
  },
  {
    path: 'products/silver-wolf-pet',
    category: '互动桌宠',
    kind: 'pet',
    name: '银狼像素桌宠',
    priceLabel: '¥19.99',
    icon: paw,
    intro: '趴窗偷玩掌机，还能陪你跑酷。',
    description:
      '把她拎到窗口边，看她趴下、坐起，悄悄掏出掌机。右键打开互动菜单，还能一起玩两局小游戏。',
    featured: [flight, beans, run],
    frames: [
      { label: '六翼巡航', src: flight, alt: '银狼在桌面上展开六片蓝紫色光翼' },
      { label: '展翼刹停', src: wings, alt: '银狼飞回原处，展开双翼刹停' },
      { label: '双豆抢食', src: beans, alt: '银狼趴在窗口边，两颗戴着墨镜的豆子在身边跑动' },
      { label: '偷玩掌机', src: handheld, alt: '银狼坐在窗沿上玩掌机' },
      { label: '迷你跑酷', src: run, alt: '迷你银狼在像素平台之间跳跃，收集豆子' },
      { label: '立体切块', src: slice, alt: '银狼挥出回旋斩，击中身旁的方块' },
    ],
    guide: {
      label: '管理工具',
      src: petdock,
      alt: 'PetDock 实机首页，显示银狼启动按钮和最近使用的桌宠',
    },
    tool: 'PetDock',
    format: '.pet',
    steps: [
      '解压 Windows 版 PetDock，双击 PetDock.exe。桌宠可独立运行，无需安装 LimeA。',
      '点「导入桌宠包」，选择银狼的 .pet 文件，输入配套激活码并导入。',
      '进入「桌宠」，选中银狼，点「启动桌宠」。右键点她就能打开互动菜单。',
    ],
  },
] as const;

export type Product = (typeof products)[number];
export type Frame = { label: string; src: string; alt: string; poster?: boolean };
