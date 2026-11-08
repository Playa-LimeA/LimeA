import { useState } from 'react';
import { File as FileFallback } from 'lucide-react';

const iconAssets = import.meta.glob<string>('../assets/material-icons/*.svg', {
  eager: true,
  import: 'default',
  query: '?url',
});

const fileNameAliases: Record<string, string> = {
  '.dockerignore': 'docker',
  '.editorconfig': 'editorconfig',
  '.env': 'settings',
  '.gitattributes': 'git',
  '.gitignore': 'git',
  '.npmrc': 'npm',
  '.nvmrc': 'nodejs_alt',
  '.prettierrc': 'prettier',
  '.yarnrc': 'yarn',
  'babel.config': 'babel',
  bun: 'lock',
  'bun.lock': 'lock',
  cargo: 'rust',
  'cargo.lock': 'lock',
  dockerfile: 'docker',
  eslint: 'eslint',
  'eslint.config': 'eslint',
  gemfile: 'gemfile',
  jest: 'jest',
  'jest.config': 'jest',
  makefile: 'makefile',
  'package-lock': 'lock',
  'pnpm-lock': 'lock',
  readme: 'readme',
  tsconfig: 'tsconfig',
  vitest: 'vitest',
  'vitest.config': 'vitest',
  yarn: 'yarn',
};

const extensionAliases: Record<string, string> = {
  backup: 'document',
  bash: 'console',
  cjs: 'javascript',
  cts: 'typescript',
  css: 'css',
  doc: 'word',
  docx: 'word',
  flac: 'audio',
  go: 'go',
  html: 'html',
  java: 'java',
  jpeg: 'image',
  jpg: 'image',
  js: 'javascript',
  jsx: 'react',
  json: 'json',
  jsonl: 'json',
  m4a: 'audio',
  m4v: 'video',
  md: 'markdown',
  mjs: 'javascript',
  mov: 'video',
  mp3: 'audio',
  mp4: 'video',
  mts: 'typescript',
  ogg: 'audio',
  opus: 'audio',
  pdf: 'pdf',
  php: 'php',
  png: 'image',
  pptx: 'powerpoint',
  py: 'python',
  responses: 'json',
  rs: 'rust',
  sb: 'storybook',
  sh: 'console',
  snap: 'snapcraft',
  sql: 'database',
  svg: 'svg',
  toml: 'toml',
  ts: 'typescript',
  tsx: 'react_ts',
  txt: 'document',
  wav: 'audio',
  weba: 'audio',
  webm: 'video',
  xlsx: 'table',
  yaml: 'yaml',
  yml: 'yaml',
  zsh: 'console',
};

export function resolveFileIconName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const leaf = normalized.slice(normalized.lastIndexOf('/') + 1).toLowerCase();
  let stem = leaf;
  const candidates = new Set([leaf]);
  while (stem.includes('.')) {
    stem = stem.slice(0, stem.lastIndexOf('.'));
    if (stem) candidates.add(stem);
  }
  for (const candidate of candidates) {
    if (fileNameAliases[candidate]) return fileNameAliases[candidate]!;
  }
  const extension = leaf.includes('.') ? leaf.slice(leaf.lastIndexOf('.') + 1) : '';
  return extensionAliases[extension] ?? extension;
}

function FileIconMask({
  className,
  size,
  src,
}: {
  className?: string | undefined;
  size: number | string;
  src: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={className ? `file-icon-fallback ${className}` : 'file-icon-fallback'}
      style={{
        width: size,
        height: size,
        WebkitMaskImage: `url("${src}")`,
        maskImage: `url("${src}")`,
      }}
    />
  );
}

export function FileIcon({
  path,
  size = 'var(--ui-icon-md)',
  className,
}: {
  path: string;
  size?: number | string;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const iconName = resolveFileIconName(path);
  const src = iconAssets[`../assets/material-icons/${iconName}.svg`];
  const fallbackSrc = iconAssets['../assets/material-icons/document.svg'];
  if (failed || !src) {
    if (fallbackSrc) return <FileIconMask className={className} size={size} src={fallbackSrc} />;
    return (
      <FileFallback
        aria-hidden="true"
        className={className}
        style={{ width: size, height: size, color: 'var(--primary-ink)' }}
        strokeWidth={1.6}
      />
    );
  }
  return (
    <img
      aria-hidden="true"
      className={className}
      style={{ width: size, height: size }}
      src={src}
      onError={() => setFailed(true)}
    />
  );
}
