import { bodyLimit, titleLimit } from '../../../../../../../shared/games/limea-world/hosting.ts';

// 不创建浏览上下文，不把任何输入节点插回文档。导入仅从惰性模板取得标题和正文。
function extract(source: string, owner: Document) {
  const template = owner.createElement('template');
  template.innerHTML = source;
  const root = template.content;
  root
    .querySelectorAll(
      'script,style,iframe,frame,embed,object,template,svg,math,noscript,canvas,meta,link,form,button,select,textarea,[hidden],[inert],[aria-hidden="true"]',
    )
    .forEach((el) => el.remove());
  root.querySelectorAll<HTMLElement>('[style]').forEach((el) => {
    const s = el.style;
    if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0') el.remove();
  });
  const heading = root.querySelector('h1') ?? root.querySelector('title');
  const title = heading?.textContent.trim();
  heading?.remove();
  root.querySelectorAll('title').forEach((el) => el.remove());
  root
    .querySelectorAll('p,section,div,li,h1,h2,h3,h4,blockquote,br,tr')
    .forEach((el) => el.after('\n'));
  return {
    title,
    body: root
      .textContent!.split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n'),
  };
}

export async function readHostingCopy(file: File, owner: Document) {
  if (!/\.(?:html?|txt)$/i.test(file.name) || file.size > 64 * 1024 || !file.size)
    throw new Error('file');
  const source = (await file.text()).trim();
  if (source.includes('\u0000') || source.includes('\uFFFD')) throw new Error('encoding');
  const { title, body } = /\.txt$/i.test(file.name)
    ? { title: '', body: source }
    : extract(source, owner);
  if (!body) throw new Error('empty');
  return {
    title: title?.slice(0, titleLimit) || '',
    body: body.slice(0, bodyLimit),
    truncated: (title?.length ?? 0) > titleLimit || body.length > bodyLimit,
  };
}
