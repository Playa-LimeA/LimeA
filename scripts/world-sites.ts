import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import type { Plugin } from 'vite';

type Source = {
  id: string;
  host: string;
  name: string;
  englishName: string;
  category: string;
  description: string;
  tags: string[];
};

const root = resolve('resources/limea-world');
const catalogId = 'virtual:world-sites';
const pagePrefix = catalogId + '/';

function visibleText(html: string) {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|svg|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replaceAll('&amp;', '&')
    .replaceAll('&nbsp;', ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// The build reads only the checked-in site manifest. Never import or evaluate site code in Node.
function prepare(site: Source) {
  const { id, host, name, englishName, category, description, tags } = site;
  if (!/^[a-z0-9-]+$/.test(id) || !/^[a-z0-9-]+\.world$/.test(host))
    throw new Error('Bad world site');
  const folder = resolve(root, 'sites', id);
  function bytes(name: string) {
    const file = realpathSync(resolve(folder, name));
    if (!file.startsWith(folder + sep)) throw new Error('Invalid world site path');
    return readFileSync(file);
  }
  const read = (name: string) => bytes(name).toString('utf8').replace(/\r\n?/g, '\n');
  const image = (name: string) => {
    const kind = name.endsWith('.svg') ? 'svg+xml' : name.endsWith('.png') ? 'png' : 'jpeg';
    return 'data:image/' + kind + ';base64,' + bytes(name).toString('base64');
  };
  let html = read('index.html');
  const scripts: string[] = [];
  html = html.replace(
    /<script\b([^>]*)>([\s\S]*?)<\/script>/gi,
    (_, attributes: string, body: string) => {
      const src = /\bsrc="([^"]+)"/.exec(attributes)?.[1];
      if (src && src !== 'app.js' && src !== 'data/characters.js')
        throw new Error('Unexpected script for ' + id);
      scripts.push(src ? read(src) : body);
      return '';
    },
  );
  // Only index displayed text and labels, never arbitrary JS, SVG paths or encoded image data.
  const labels = [englishName, ...tags];
  if (id === 'ai-niang') {
    for (const match of scripts.join('\n').matchAll(/"(?:name|model|nickname)":\s*"([^"]+)"/g))
      labels.push(match[1]!);
  }
  // The newspaper stores article copy in a literal array. Extract the text without running app.js.
  const news: string[] = [];
  if (id === 'chengwan-morning') {
    const articles = scripts.join('\n').split('var ARTICLES = [')[1]?.split('\n  ];')[0] ?? '';
    for (const match of articles.matchAll(
      /^[ \t]*(?:(?:title|summary|author):[ \t]*)?'([^'\n]+)',?[ \t]*$/gm,
    ))
      news.push(match[1]!);
  }
  const info = {
    host,
    name,
    category,
    description,
    labels,
    title: visibleText(html.match(/<title>(.*?)<\/title>/i)?.[1] ?? name),
    body: [visibleText(html.split(/<body\b[^>]*>/i)[1] ?? ''), ...news].join(' '),
    icon: image('logo.svg'),
  };
  const media: Record<string, string> = {};
  const source = scripts
    .join('\n;\n')
    .replace(/(['"])(images\/[a-zA-Z0-9_/-]+\.(?:png|jpg))\1/g, (_, _quote, file: string) => {
      // The gallery deliberately hides illustrations that haven't been drawn yet.
      if (file.startsWith('images/gallery/') && !existsSync(resolve(folder, file))) return "''";
      media[file] = image(file);
      return 'worldImages[' + JSON.stringify(file) + ']';
    });
  // This exact, guarded script is the unit hashed by both the parent CSP and the isolated page.
  const script = [
    '(function () {',
    "if (window === top || window.origin !== 'null' || location.href !== 'about:srcdoc') return;",
    "const worldImages = JSON.parse(document.getElementById('world-images').content.textContent);",
    'const store = new Map();',
    'const localStorage = {getItem:k=>store.get(k)??null, setItem:(k,v)=>store.set(k,String(v)), removeItem:k=>store.delete(k)};',
    source,
    '})();',
  ]
    .join('\n')
    .replace(/<\/script/gi, '<\\/script');
  const hash = "'sha256-" + createHash('sha256').update(script).digest('base64') + "'";
  const policy =
    "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; script-src " +
    hash;
  const page = html
    .replace(
      /<head>/i,
      '<head><meta http-equiv="Content-Security-Policy" content="' + policy + '">',
    )
    .replace(
      /<link rel="stylesheet" href="styles.css">/,
      () => '<style>' + read('styles.css') + '</style>',
    )
    .replace(/logo\.svg|images\/[a-zA-Z0-9_/-]+\.(?:png|jpg)/g, image)
    .replace(
      /<\/body>/i,
      () =>
        '<template id="world-images">' +
        JSON.stringify(media) +
        '</template><script>' +
        script +
        '</script></body>',
    );
  return { id, info, hash, page };
}

export function readWorldSites() {
  const manifest: { sites: Source[] } = JSON.parse(
    readFileSync(resolve(root, 'index.json'), 'utf8'),
  );
  const hosts = new Set<string>();
  return manifest.sites.map((site) => {
    if (hosts.has(site.host)) throw new Error('Duplicate virtual host ' + site.host);
    hosts.add(site.host);
    return prepare(site);
  });
}

export function worldSites() {
  let cached: ReturnType<typeof readWorldSites> | undefined;
  const pages = () => (cached ??= readWorldSites());
  const plugin: Plugin = {
    name: 'limea-world-sites',
    resolveId(id) {
      if (id === catalogId || id.startsWith(pagePrefix)) return '\0' + id;
    },
    load(id) {
      if (id === '\0' + catalogId) {
        const entries = pages().map(
          ({ id, info }) =>
            '{ ...' +
            JSON.stringify(info) +
            ', load: () => import("' +
            pagePrefix +
            id +
            '").then(m => m.default) }',
        );
        return 'export default [' + entries.join(',') + ']';
      }
      if (id.startsWith('\0' + pagePrefix)) {
        const site = pages().find((s) => id === '\0' + pagePrefix + s.id);
        if (site) return 'export default ' + JSON.stringify(site.page);
      }
    },
  };
  return {
    plugin,
    hashes: () =>
      pages()
        .map((s) => s.hash)
        .join(' '),
  };
}
