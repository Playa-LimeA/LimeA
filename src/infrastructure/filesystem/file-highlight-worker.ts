import { parentPort } from 'node:worker_threads';
import { createHighlighterCore } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import dark from 'shiki/themes/github-dark.mjs';

const languages = {
  tsx: () => import('shiki/langs/tsx.mjs'),
  typescript: () => import('shiki/langs/typescript.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  shellscript: () => import('shiki/langs/shellscript.mjs'),
};
async function start() {
  const highlighter = await createHighlighterCore({
    themes: [dark],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  });
  parentPort!.postMessage({ type: 'ready' });
  const highlight = async (input: { code: string; language: keyof typeof languages }) => {
    try {
      if (!Object.hasOwn(languages, input.language)) throw new Error('language');
      await highlighter.loadLanguage(await languages[input.language]());
      const result = highlighter.codeToTokens(input.code, {
        lang: input.language,
        theme: 'github-dark',
      });
      if (result.tokens.reduce((count, line) => count + line.length, 0) > 40_000)
        throw new Error('token-budget');
      // 结果只保留可克隆的标记；不返回 HTML、状态对象和可执行函数。
      const output = {
        type: 'result',
        fg: result.fg,
        bg: result.bg,
        tokens: result.tokens.map((line) =>
          line.map((token) => ({
            content: token.content,
            color: token.color,
            offset: token.offset,
          })),
        ),
      };
      if (Buffer.byteLength(JSON.stringify(output)) > 1024 * 1024) throw new Error('output-budget');
      parentPort!.postMessage(output);
    } catch {
      parentPort!.postMessage({ type: 'failed' });
    }
  };
  parentPort!.once('message', (input: { code: string; language: keyof typeof languages }) => {
    void highlight(input);
  });
}
void start().catch(() => parentPort!.postMessage({ type: 'failed' }));
