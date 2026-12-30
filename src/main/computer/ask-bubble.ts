import type { AskAnswer, AskQuestionView } from '../../shared/contracts/tools/ask.ts';

/** 气泡的结局：整批答案、转回主窗作答，或被外部关闭（undefined）。 */
export type BubbleOutcome = AskAnswer[] | 'reveal' | undefined;
export interface BubbleWindow {
  render(html: string, height: number): void;
  dispose(): void;
}
export interface BubbleDeps {
  open(events: { click(command: string): void; lost(): void }): BubbleWindow;
  shortcuts: {
    register(key: string, action: () => void): boolean;
    unregister(key: string): void;
  };
}

const escape = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

export function bubbleHtml(
  questions: readonly AskQuestionView[],
  index: number,
  selected: ReadonlySet<number>,
  unavailable: readonly string[],
) {
  const question = questions[index]!;
  const multi = question.type === 'multi';
  const options = question.options
    .map(
      (option, i) =>
        `<a target="_blank" href="https://limea.invalid/pick/${i + 1}"${selected.has(i) ? ' class="on"' : ''}>` +
        `<kbd>Alt ${i + 1}</kbd><span><b>${escape(option.label)}${option.recommended ? '（推荐）' : ''}</b>` +
        (option.description ? `<small>${escape(option.description)}</small>` : '') +
        '</span></a>',
    )
    .join('');
  return (
    `<header>LimeA 想问你${questions.length > 1 ? ` · ${index + 1}/${questions.length}` : ''}</header>` +
    `<p>${escape(question.question)}</p>${options}` +
    (multi
      ? '<a target="_blank" href="https://limea.invalid/confirm" class="confirm"><kbd>Alt Enter</kbd><span><b>确认所选</b></span></a>'
      : '') +
    '<a target="_blank" href="https://limea.invalid/reveal" class="other"><kbd>Alt 0</kbd><span>去主窗回答</span></a>' +
    (unavailable.length
      ? `<footer>${escape(unavailable.join('、'))} 被其他程序占用，请点击选项</footer>`
      : '')
  );
}

// 换题后忽略作答输入。需长于系统默认的按键重复延迟（500ms），挡住双击和长按连发。
const settleMs = 600;

/** 快捷键只在气泡存在期间注册；任何结局都会注销并销毁窗口。 */
export function askBubble(
  deps: BubbleDeps,
  questions: readonly AskQuestionView[],
  signal: AbortSignal,
): Promise<BubbleOutcome> {
  if (signal.aborted) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const answers: AskAnswer[] = [];
    let index = 0,
      quietUntil = 0;
    const selected = new Set<number>();
    const registered: string[] = [];
    const unavailable: string[] = [];
    let view: BubbleWindow | undefined,
      done = false;
    const finish = (outcome: BubbleOutcome) => {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', abort);
      for (const key of registered) deps.shortcuts.unregister(key);
      view?.dispose();
      resolve(outcome);
    };
    const abort = () => finish(undefined);
    const render = () => {
      const question = questions[index]!;
      const height = question.options.reduce(
        (sum, option) => sum + (option.description ? 58 : 40),
        150 + Math.ceil(question.question.length / 22) * 20,
      );
      view!.render(bubbleHtml(questions, index, selected, unavailable), height);
    };
    const next = () => {
      const question = questions[index]!;
      answers.push({
        id: question.id,
        selected: question.options.filter((_, i) => selected.has(i)).map((o) => o.label),
      });
      selected.clear();
      if (++index === questions.length) finish(answers);
      else {
        quietUntil = Date.now() + settleMs;
        render();
      }
    };
    const pick = (i: number) => {
      const question = questions[index];
      if (done || !question || i >= question.options.length) return;
      if (question.type === 'multi') {
        if (!selected.delete(i)) selected.add(i);
        render();
      } else {
        selected.add(i);
        next();
      }
    };
    const command = (name: string) => {
      if (done) return;
      if (name === 'reveal') finish('reveal');
      else if (Date.now() < quietUntil)
        // 连续的重复输入不断顺延，停手后才接受下一题的作答。
        quietUntil = Date.now() + settleMs;
      else if (name === 'confirm') {
        if (questions[index]?.type === 'multi' && selected.size) next();
      } else if (name.startsWith('pick/')) pick(Number(name.slice(5)) - 1);
    };
    signal.addEventListener('abort', abort, { once: true });
    try {
      view = deps.open({ click: command, lost: () => finish('reveal') });
      const count = Math.max(...questions.map((q) => q.options.length));
      const keys: [string, string][] = Array.from({ length: count }, (_, i) => [
        'Alt+' + (i + 1),
        'pick/' + (i + 1),
      ]);
      keys.push(['Alt+0', 'reveal']);
      if (questions.some((q) => q.type === 'multi')) keys.push(['Alt+Return', 'confirm']);
      for (const [key, name] of keys) {
        let ok = false;
        try {
          ok = deps.shortcuts.register(key, () => command(name));
        } catch {
          /* 按无法注册处理。 */
        }
        (ok ? registered : unavailable).push(key);
      }
      render();
    } catch {
      finish('reveal');
    }
  });
}
