import { builtinModules } from 'node:module';
import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import prettier from 'eslint-config-prettier/flat';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const browserFiles = [
  'src/renderer/**/*.ts',
  'src/ui/**/*.{ts,tsx}',
  'src/plugins/renderer/**/*.ts',
];
const nodeFiles = [
  'src/{main,backend,preload,application,infrastructure,integrations,harness}/**/*.ts',
  '*.mjs',
  '*.ts',
  'scripts/**/*.{mjs,mts}',
];
const nodeModules = [...new Set(builtinModules.map((name) => name.replace(/^node:/, '')))];

// Use ESLint's existing import/AST rules; only the LimeA layer boundaries live here.
// Hex-escaped slashes also work in esquery's regular-expression selectors.
function layerRestrictions({ layers, packages = [], denyNode = false, publicImports = {} }) {
  const layerPattern = `^(?:@/|(?:\\.\\.?/)+(?:src/)?)(?:${layers.join('|')})(?:/|$)`;
  const packagePattern = packages.length > 0 ? `^(?:${packages.join('|')})(?:/|$)` : null;
  const message = '保持模块边界：通过 shared 公开契约及注入的服务调用实现';
  const patterns = [{ regex: layerPattern, message }];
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
    packagePattern,
    ...(denyNode ? ['^node:', `^(?:${nodeModules.join('|')})(?:/|$)`] : []),
  ].filter(Boolean);
  return {
    'no-restricted-imports': ['error', { patterns }],
    'no-restricted-syntax': [
      'error',
      ...dynamicPatterns.map((pattern) => ({
        selector: `ImportExpression > Literal.source[value=/${pattern.replaceAll('/', '\\x2F')}/]`,
        message,
      })),
    ],
  };
}

export default defineConfig(
  globalIgnores([
    'out/**',
    'dist/**',
    'release/**',
    'artifacts/**',
    'internal-docs/**',
    'src/ui/default/assets/**',
    'src/infrastructure/database/migrations/**',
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
  {
    files: ['src/**/*.{ts,tsx}', 'electron.vite.config.ts', 'scripts/**/*.mts'],
    ignores: [
      'src/application/conversations/tool-permissions.test.ts',
      'src/application/search/search-service.test.ts',
      'src/application/search/search-run.test.ts',
      'src/infrastructure/web/web-fetcher.test.ts',
      'src/infrastructure/web/search-http.test.ts',
      'src/integrations/models/web-search.test.ts',
      'src/ui/default/features/chat/web-search.test.ts',
      'tests/web-search-electron.test.ts',
    ],
    extends: [tseslint.configs.recommended],
    languageOptions: {
      parserOptions: {
        project: [
          './tsconfig.main.json',
          './tsconfig.preload.json',
          './tsconfig.renderer.json',
          './tsconfig.config.json',
          './tsconfig.sqlite-probe.json',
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
    files: ['tests/**/*.{mjs,cjs}'],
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
  {
    files: ['src/harness/**/*.ts'],
    rules: layerRestrictions({
      layers: ['renderer', 'ui', 'preload', 'main', 'backend', 'application'],
      packages: ['electron', 'react', 'react-dom'],
    }),
  },
  {
    files: [
      'src/application/conversations/tool-permissions.test.ts',
      'src/application/search/search-service.test.ts',
      'src/application/search/search-run.test.ts',
      'src/infrastructure/web/web-fetcher.test.ts',
      'src/infrastructure/web/search-http.test.ts',
      'src/integrations/models/web-search.test.ts',
      'src/ui/default/features/chat/web-search.test.ts',
      'tests/web-search-electron.test.ts',
    ],
    extends: [tseslint.configs.recommended],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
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
