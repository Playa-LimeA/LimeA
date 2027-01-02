import { builtinModules } from 'node:module';
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import prettier from 'eslint-config-prettier/flat';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const browserFiles = [
  'services/website/src/**/*.{ts,tsx}',
  'src/renderer/**/*.ts',
  'src/ui/**/*.{ts,tsx}',
  'src/plugins/renderer/**/*.ts',
];
const nodeFiles = [
  'src/{main,backend,preload,application,infrastructure,integrations,harness}/**/*.ts',
  'packages/*/src/**/*.ts',
  'packages/model-catalog/{data,scripts,tests}/**/*.ts',
  '*.mjs',
  '*.ts',
  'scripts/**/*.{mjs,mts,ts}',
];
const nodeModules = [...new Set(builtinModules.map((name) => name.replace(/^node:/, '')))];

// Use ESLint's existing import/AST rules; only the LimeA layer boundaries live here.
// Hex-escaped slashes also work in esquery's regular-expression selectors.
function layerRestrictions({
  layers,
  packages = [],
  denyNode = false,
  publicImports = {},
  restrictedPaths = [],
}) {
  const layerPattern = `^(?:@/|(?:\\.\\.?/)+(?:src/)?)(?:${layers.join('|')})(?:/|$)`;
  const packagePattern = packages.length > 0 ? `^(?:${packages.join('|')})(?:/|$)` : null;
  const message = '保持模块边界：通过 shared 公开契约及注入的服务调用实现';
  const patterns = [layerPattern, ...restrictedPaths].map((regex) => ({ regex, message }));
  for (const name of packages) {
    if (publicImports[name]) patterns.push({ regex: `^${name}/`, message });
    patterns.push({
      regex: publicImports[name] ? `^${name}$` : `^${name}(?:/|$)`,
      message,
      ...(publicImports[name] ? { allowImportNames: publicImports[name] } : {}),
    });
  }
  if (denyNode)
    patterns.push({
      group: ['node:*', ...nodeModules, ...nodeModules.map((name) => `${name}/*`)],
      message: '此层不能直接访问 Node.js 系统能力',
    });
  const dynamicPatterns = [
    layerPattern,
    ...restrictedPaths,
    packagePattern,
    ...(denyNode ? ['^node:', `^(?:${nodeModules.join('|')})(?:/|$)`] : []),
  ].filter(Boolean);
  return {
    'no-restricted-imports': ['error', { patterns }],
    'no-restricted-syntax': [
      'error',
      ...dynamicPatterns.flatMap((pattern) =>
        ['ImportExpression', 'TSImportType'].map((kind) => ({
          selector: `${kind} > Literal.source[value=/${pattern.replaceAll('/', '\\x2F')}/]`,
          message,
        })),
      ),
    ],
  };
}

export default defineConfig(
  globalIgnores([
    'out/**',
    'dist/**',
    'release/**',
    'artifacts/**',
    '.claude/worktrees/**',
    'coverage/**',
    'examples/**',
    'internal-docs/**',
    // 独立部署服务在自身目录运行质量检查。
    'services/oauth-relay/**',
    'services/account/**',
    'services/website/dist/**',
    // 本地独立角色库和插件工作区不进主仓库质量门禁。
    'LimeA-Characters/**',
    'LimeA-Plugins/**',
    'LimeA-Web/**',
    // 虚拟互联网站点是独立静态网页，不参与主程序质量门禁。
    'resources/limea-world/**',
    'src/ui/default/assets/**',
    'src/infrastructure/database/migrations/**',
    'packages/*/dist/**',
    'packages/model-catalog/src/generated/**',
    'LICENSES/**',
    '**/*.tsbuildinfo',
  ]),
  {
    files: ['**/*.{js,mjs,cjs,ts,tsx,mts}'],
    extends: [js.configs.recommended],
    languageOptions: { ecmaVersion: 'latest', globals: globals['shared-node-browser'] },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      'no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
      'no-empty': ['error', { allowEmptyCatch: true }],
    },
  },
  { files: ['packages/**/*.d.ts'], extends: [tseslint.configs.recommended] },
  { files: ['services/website/**/*.{ts,tsx}'], extends: [tseslint.configs.recommended] },
  {
    files: [
      'src/**/*.{ts,tsx}',
      'packages/*/src/**/*.ts',
      'packages/model-catalog/{data,scripts,tests}/**/*.ts',
      'electron.vite.config.ts',
      'scripts/**/*.{mts,ts}',
    ],
    ignores: ['src/**/*.test.ts', 'packages/*/src/**/*.test.ts', 'packages/*/tests/**/*.test.ts'],
    extends: [tseslint.configs.recommended],
    languageOptions: {
      parserOptions: {
        project: [
          './tsconfig.main.json',
          './tsconfig.preload.json',
          './tsconfig.renderer.json',
          './tsconfig.config.json',
          './tsconfig.sqlite-probe.json',
          './packages/search-providers/tsconfig.json',
          './packages/model-catalog/tsconfig.check.json',
        ],
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      '@typescript-eslint/await-thenable': 'error',
    },
  },
  { files: nodeFiles, languageOptions: { globals: globals.node } },
  { files: browserFiles, languageOptions: { globals: globals.browser } },
  // Electron integration tests contain code that runs in both the test process and page.evaluate.
  {
    files: ['tests/**/*.{mjs,cjs,ts,tsx}'],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
  {
    files: browserFiles,
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
      ...layerRestrictions({
        layers: [
          'main',
          'backend',
          'preload',
          'application',
          'infrastructure',
          'integrations',
          'harness',
          'plugins/backend',
        ],
        packages: ['electron', 'ai', '@ai-sdk'],
        denyNode: true,
      }),
    },
  },
  {
    files: ['src/ui/default/features/chat/message-events.ts'],
    rules: layerRestrictions({
      layers: [
        'main',
        'backend',
        'preload',
        'application',
        'infrastructure',
        'integrations',
        'harness',
        'plugins/backend',
      ],
      packages: ['electron', 'ai', '@ai-sdk'],
      denyNode: true,
      publicImports: { ai: ['readUIMessageStream', 'UIMessage', 'UIMessageChunk'] },
    }),
  },
  {
    files: ['src/shared/**/*.ts'],
    rules: layerRestrictions({
      layers: [
        'main',
        'backend',
        'preload',
        'renderer',
        'ui',
        'application',
        'infrastructure',
        'integrations',
        'harness',
        'plugins',
      ],
      packages: ['electron', 'react', 'react-dom', 'ai', '@ai-sdk'],
      denyNode: true,
    }),
  },
  {
    files: ['src/shared/contracts/chat.ts', 'src/shared/contracts/approvals.ts'],
    rules: layerRestrictions({
      layers: [
        'main',
        'backend',
        'preload',
        'renderer',
        'ui',
        'application',
        'infrastructure',
        'integrations',
        'harness',
        'plugins',
      ],
      packages: ['electron', 'react', 'react-dom', 'ai', '@ai-sdk'],
      denyNode: true,
      publicImports: { ai: ['UIMessageChunk'] },
    }),
  },
  {
    files: ['src/preload/**/*.ts'],
    rules: layerRestrictions({
      layers: [
        'main',
        'backend',
        'renderer',
        'ui',
        'application',
        'infrastructure',
        'integrations',
        'harness',
        'plugins',
      ],
      denyNode: true,
    }),
  },
  {
    files: ['src/{application,infrastructure,integrations,backend}/**/*.ts'],
    rules: layerRestrictions({
      layers: ['renderer', 'ui', 'preload', 'main'],
      packages: ['electron', 'react', 'react-dom'],
    }),
  },
  // 应用层整体不再直接引用基础设施适配实现与后台装配，只经本层端口由装配注入。
  // 供应商接入（integrations）与插件宿主仍有直接协作方，由下面逐项的规则继续收紧。
  {
    files: ['src/application/**/*.ts'],
    rules: layerRestrictions({
      layers: ['renderer', 'ui', 'preload', 'main', 'backend', 'infrastructure'],
      packages: ['electron', 'react', 'react-dom'],
    }),
  },
  // 应用层按职责分批治理：已改为依赖本层端口的目录不再直接引用适配实现。
  // 同时保留上一块的界面与主进程禁项，因为同一规则在后一块中会整体覆盖。
  {
    files: [
      'src/application/ports/**/*.ts',
      'src/application/commands/**/*.ts',
      // message-image-service 仍直接访问文件系统实现，留待文件系统批次。
      'src/application/images/image-{budget,service}*.ts',
      // 同目录的 knowledge-service 仍引用工作区路径判定，留待文件系统批次。
      'src/application/knowledge/knowledge-import*.ts',
      'src/application/knowledge/knowledge-service*.ts',
      'src/application/files/workspace-rules*.ts',
      'src/application/files/file-change-rewind*.ts',
      'src/application/conversations/{command,file}-authorization*.ts',
      'src/application/connections/**/*.ts',
      'src/application/conversations/tool-permissions*.ts',
    ],
    rules: layerRestrictions({
      layers: [
        'renderer',
        'ui',
        'preload',
        'main',
        'backend',
        'infrastructure',
        'integrations',
        'plugins',
      ],
      packages: ['electron', 'react', 'react-dom'],
    }),
  },
  // 搜索、插件与技能服务已改为依赖本层端口和内核端口；插件宿主仍是它们的直接协作方，
  // 插件层暂不禁止。
  {
    files: [
      'src/application/search/**/*.ts',
      'src/application/plugins/**/*.ts',
      'src/application/skills/**/*.ts',
    ],
    rules: layerRestrictions({
      layers: ['renderer', 'ui', 'preload', 'main', 'backend', 'infrastructure', 'integrations'],
      packages: ['electron', 'react', 'react-dom'],
    }),
  },
  {
    files: ['src/harness/**/*.ts'],
    rules: layerRestrictions({
      layers: [
        'renderer',
        'ui',
        'preload',
        'main',
        'backend',
        'application',
        'infrastructure',
        'integrations',
        'plugins',
      ],
      packages: ['electron', 'react', 'react-dom'],
    }),
  },
  {
    files: ['src/plugins/backend/**/*.ts'],
    rules: layerRestrictions({
      layers: ['renderer', 'ui', 'preload', 'main', 'backend', 'application'],
      packages: ['electron', 'react', 'react-dom'],
      restrictedPaths: [
        '^(?:@/|(?:\\.\\.?/)+(?:src/)?)(?:harness(?:\\.ts)?$|harness/(?!ports/))',
        '^(?:@/|(?:\\.\\.?/)+(?:src/)?)harness/ports/(?:.*/)?\\.\\.(?:/|$)',
      ],
    }),
  },
  // 测试直接导入 src 源码，不参与分层限制；只做语法与未使用变量检查。
  // 放在分层限制块之后以覆盖其中的 no-restricted-* 规则。
  {
    files: [
      'tests/**/*.{ts,tsx}',
      'src/**/*.test.ts',
      'packages/*/tests/**/*.test.ts',
      'packages/*/src/**/*.test.ts',
    ],
    extends: [tseslint.configs.recommended],
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
      'no-restricted-imports': 'off',
      'no-restricted-syntax': 'off',
    },
  },
  prettier,
);
