// 只处理发布文件，不在制包进程执行站点脚本。作品正文用于检索，原画和录音独立保存。
type Work = {
  id: string;
  title: string;
  author: string;
  tags: string[];
  paragraphs: string[];
  recording?: string;
  feature?: { issue: number };
};

export function prepareApartment(read: (path: string) => string, add: (path: string) => void) {
  const works: Work[] = JSON.parse(read('src/works.json'));
  const residents: { id: string; name: string; aka: string }[] = JSON.parse(
    read('src/residents.json'),
  );
  const assets: Record<string, string> = {};
  const include = (key: string, path: string) => {
    if (Object.hasOwn(assets, key)) throw new Error('Duplicate media: ' + key);
    add(path);
    assets[key] = path;
  };
  for (const id of [...works.map((w) => w.id), ...residents.map((r) => 'face-' + r.id)]) {
    if (!/^[a-z0-9-]+$/.test(id)) throw new Error('Invalid illustration ID');
    include(id, 'images/' + id + '.webp');
  }
  for (const work of works) {
    if (!work.recording) continue;
    for (const ext of ['mp4', 'm4a', 'webp']) {
      const name = work.id + '.' + ext;
      include(name, 'media/' + name);
    }
  }
  add('THIRD-PARTY-NOTICES.txt');
  const wink = 'data:image/svg+xml;base64,' + Buffer.from(read('logo-wink.svg')).toString('base64');
  const html = read('index.html')
    .replace('./logo.svg', 'logo.svg')
    .replace(
      /<link rel="stylesheet"( id="wink-style")? href="\.\/([a-z-]+\.css)" \/>/g,
      (_, id, path) =>
        '<style' + (id || '') + '>' + read(path).replaceAll('./logo-wink.svg', wink) + '</style>',
    )
    .replace(
      '<script defer src="./scripts/app.js"></script>',
      '<style>.recording-extras a{display:none}</style>',
    )
    .replace(
      '<div id="root"></div>',
      '<div id="apartment-art" hidden></div><div id="root">正在打开 AI 公寓…</div>',
    );
  return {
    html,
    info: {
      assets,
      residents: residents.map((r) => r.name + ' ' + r.aka),
      works: works.map(({ id, title, author, tags, paragraphs, feature }) => ({
        id,
        title,
        author,
        issue: feature?.issue,
        body: [...paragraphs, ...tags].join(' '),
      })),
    },
    // 在隔离页内创建媒体地址。页面销毁时浏览器会回收它们，父页无需开放 blob: 脚本或图片。
    script: bootstrap + '\n' + read('scripts/app.js') + '\n});\nchannel.port1.start();',
  };
}

const bootstrap = `
const channel = new MessageChannel();
window.parent.postMessage({type:'limea-world:request-media'}, '*', [channel.port2]);
channel.port1.addEventListener('message', async function start(event) {
  channel.port1.close();
  const { files, article } = event.data;
  const art = {logo: document.querySelector('link[rel=icon]').href};
  try {
    await Promise.all(Object.entries(files).map(async ([key, blob]) => {
      if (!blob.type.startsWith('image/')) {
        art[key] = URL.createObjectURL(blob);
        return;
      }
      art[key] = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
    }));
    document.getElementById('apartment-art').textContent = JSON.stringify(art);
  } catch {
    document.getElementById('root').textContent = '无法读取公寓插画，请重新打开。';
    return;
  }
  if (article && Object.hasOwn(files, article)) location.hash = '#/work/' + article;
  document.addEventListener('click', event => {
    const link = event.target.closest('a');
    if (!link) return;
    const href = link.getAttribute('href');
    if (href === '#') return;
    event.preventDefault();
    if (href?.startsWith('#/')) location.hash = href;
  }, true);
`;
