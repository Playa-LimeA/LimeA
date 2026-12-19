import { Fragment, memo, useState, type ReactNode } from 'react';
import { marked, type MarkedToken, type Token } from 'marked';
import type { briefImages } from '../../../../../../shared/games/limea-world/brief-images';
import graduation from './internet/blibili/covers/live-photo.webp?url';
import city from './internet/blibili/covers/live-street.webp?url';
import studio from './internet/blibili/covers/live-studio.webp?url';
import audio from './internet/blibili/covers/live-audio.webp?url';
import sunset from './internet/forum/photos/city-window.webp?url';
import train from './internet/forum/photos/city-train.webp?url';
import desk from './internet/forum/photos/maker-after.webp?url';
import rain from './internet/forum/photos/city-puddle.webp?url';
import camera from './internet/notes/photos/camera.webp?url';
import keyboard from './internet/notes/photos/keyboard.webp?url';
import { BriefFigure } from './brief-figure';
import './brief-markdown.css';

const art: Record<keyof typeof briefImages, string> = {
  graduation,
  city,
  studio,
  audio,
  sunset,
  train,
  desk,
  rain,
  camera,
  keyboard,
};
const images = new Map(Object.entries(art).map(([name, url]) => ['images/' + name + '.webp', url]));

function Illustration({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  const url = images.get(src.replace(/^\.\//, ''));
  if (!url || failed) return <span className="lw-brief-alt">{alt}</span>;
  return (
    <span className="lw-brief-image">
      <img src={url} alt={alt} draggable={false} onError={() => setFailed(true)} />
      {alt && <span>{alt}</span>}
    </span>
  );
}

// 只取 Markdown 语法结构。链接保留文字，原始 HTML 作为文本，模型不能提供 DOM 属性。
function render(tokens: Token[], depth = 0): ReactNode {
  if (depth > 16) return tokens.map((token) => token.raw).join('');
  const nested = (parts: Token[]) => render(parts, depth + 1);
  function node(token: MarkedToken): ReactNode {
    switch (token.type) {
      case 'space':
      case 'def':
        return null;
      case 'text':
        return token.tokens?.length ? nested(token.tokens) : token.text;
      case 'escape':
      case 'html':
        return token.text;
      case 'paragraph':
        return <p>{nested(token.tokens)}</p>;
      case 'heading': {
        const Heading = token.depth <= 2 ? 'h2' : token.depth === 3 ? 'h3' : 'h4';
        return <Heading>{nested(token.tokens)}</Heading>;
      }
      case 'strong':
        return <strong>{nested(token.tokens)}</strong>;
      case 'em':
        return <em>{nested(token.tokens)}</em>;
      case 'del':
        return <del>{nested(token.tokens)}</del>;
      case 'link':
        return nested(token.tokens);
      case 'image':
        return <Illustration key={token.href} src={token.href} alt={token.text} />;
      case 'br':
        return <br />;
      case 'hr':
        return <hr />;
      case 'blockquote':
        return <blockquote>{nested(token.tokens)}</blockquote>;
      case 'list':
        return token.ordered ? (
          <ol start={Number(token.start)}>{nested(token.items)}</ol>
        ) : (
          <ul>{nested(token.items)}</ul>
        );
      case 'list_item':
        return <li data-task={token.task || undefined}>{nested(token.tokens)}</li>;
      case 'checkbox':
        return token.checked ? '☑ ' : '☐ ';
      case 'codespan':
        return <code>{token.text}</code>;
      case 'code':
        return token.lang === 'svg' ? (
          <BriefFigure source={token.text} />
        ) : (
          <pre>
            <code>{token.text}</code>
          </pre>
        );
      case 'table': {
        const row = (cells: typeof token.header) =>
          cells.map((cell, i) => {
            const Cell = cell.header ? 'th' : 'td';
            return (
              <Cell key={i} style={{ textAlign: cell.align ?? 'left' }}>
                {nested(cell.tokens)}
              </Cell>
            );
          });
        return (
          <div className="lw-brief-table">
            <table>
              <thead>
                <tr>{row(token.header)}</tr>
              </thead>
              <tbody>
                {token.rows.map((cells, i) => (
                  <tr key={i}>{row(cells)}</tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      }
    }
  }
  // 未注册自定义扩展，只有 marked 的标准词元。
  return tokens.map((token, i) => <Fragment key={i}>{node(token as MarkedToken)}</Fragment>);
}

function typeset(source: string) {
  try {
    const body = /^```(?:md|markdown)\s*\n([\s\S]*?)\n```$/i.exec(source)?.[1] ?? source;
    return render(marked.lexer(body, { gfm: true }));
  } catch {
    return <p>{source}</p>;
  }
}

export const ChatMarkdown = memo(function ChatMarkdown({ text }: { text: string }) {
  return <div className="lw-brief-markdown lw-im-bubble">{typeset(text)}</div>;
});

// 旧提案可能把三个段落连在同一行。只把已知栏目提为小标题，不改写存档。
function legacyBrief(text: string) {
  return text
    .replace(/^宣传简报[：:]\s*/, '')
    .replace(/(?:^|([。！？；])|\s)\s*(需求证据|主要风险)[：:]\s*/g, '$1\n\n## $2\n\n');
}

export const BriefMarkdown = memo(function BriefMarkdown({
  description,
  readme,
}: {
  description: string;
  readme?: string | undefined;
}) {
  return (
    <div className="lw-brief-markdown" data-brief="">
      {readme ? (
        <>
          <p className="lw-brief-lead">{description}</p>
          {typeset(readme)}
        </>
      ) : (
        typeset(legacyBrief(description))
      )}
    </div>
  );
});
