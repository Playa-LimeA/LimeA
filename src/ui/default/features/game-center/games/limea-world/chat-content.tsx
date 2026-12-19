import { memo } from 'react';
import { Table2 } from 'lucide-react';
import type { ReplyTable } from '../../../../../../shared/games/reply-table';
import { bold, chatBlocks } from './chat-markup';

function inline(text: string) {
  return text.split(bold).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part));
}

export const ChatMarkdown = memo(function ChatMarkdown({ text }: { text: string }) {
  return chatBlocks(text).map((block, i) => {
    if ('items' in block) {
      const List = block.tag;
      return (
        <List key={i} start={block.start}>
          {block.items.map((item, j) => (
            <li key={j}>{inline(item)}</li>
          ))}
        </List>
      );
    }
    const Tag = block.tag;
    return <Tag key={i}>{inline(block.text)}</Tag>;
  });
});

export const ChatTable = memo(function ChatTable({ table }: { table: ReplyTable }) {
  return (
    <figure className="lw-im-table">
      <figcaption>
        <Table2 size={16} aria-hidden />
        {table.title}
      </figcaption>
      <div>
        <table aria-label={table.title}>
          <thead>
            <tr>
              {table.columns.map((label, i) => (
                <th scope="col" key={i}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, i) => (
              <tr key={i}>
                {row.map((cell, j) => (
                  <td key={j}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
});
