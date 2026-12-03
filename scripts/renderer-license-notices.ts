import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Plugin } from 'vite';

// Vite 原生许可清单每包只读取首份许可，且不处理独立 worker。
// 只访问实际分块涉及的包，补充其余声明和 worker 所用许可。
export function rendererLicenseNotices(worker: boolean): Plugin {
  return {
    name: 'limea-renderer-license-notices',
    apply: 'build',
    generateBundle(_, bundle) {
      const packages = new Set<string>();
      const chunks = Object.values(bundle).filter((entry) => entry.type === 'chunk');
      for (const chunk of chunks) {
        for (const id of chunk.moduleIds) {
          if (id.startsWith('\0')) continue;
          const packagePath = /^.*\/node_modules\/(?:@[^/]+\/)?[^/?]+/.exec(
            id.replaceAll('\\', '/'),
          )?.[0];
          if (packagePath) packages.add(packagePath);
        }
      }

      const sections = new Map<string, string>();
      for (const directory of packages) {
        const manifest = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')) as {
          name: string;
          version: string;
        };
        const files = readdirSync(directory, { withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => entry.name);
        const nativeLicense = files.find((file) => /^(licen[cs]e|copying)/i.test(file));
        for (const file of files) {
          if (
            !/^(?:(?:licen[cs]es?|copying|copyright|notices?)(?:$|[._ -])|third[-_ ]?party)/i.test(
              file,
            )
          )
            continue;
          if (/\.(?:[cm]?js|ts|map)$/i.test(file)) continue;
          if (!worker && file === nativeLicense) continue;
          const title = `${manifest.name}@${manifest.version} — ${file}`;
          sections.set(title, readFileSync(join(directory, file), 'utf8').trim());
        }
      }
      if (!sections.size) return;
      const entry = chunks.find((chunk) => chunk.isEntry);
      const fileName = worker && entry ? `${entry.fileName}.licenses.txt` : 'renderer-notices.txt';
      const source = [...sections.keys()]
        .sort()
        .map((title) => `${title}\n\n${sections.get(title)}\n`)
        .join('\n');
      this.emitFile({ type: 'asset', fileName, source });
    },
  };
}
