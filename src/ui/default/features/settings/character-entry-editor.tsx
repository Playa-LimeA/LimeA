import { useId, useRef, useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Switch } from '../../components/ui/switch';
import { Textarea } from '../../components/ui/textarea';
import {
  readExamples,
  readWorldbook,
  replaceEntry,
  writeExample,
  writeWorldbookEntry,
  type ExampleDraft,
  type WorldbookDraft,
} from '../../../../shared/character-entry-format';

const emptyWorldbook = (): WorldbookDraft => ({
  name: '',
  id: '',
  triggers: '',
  permanent: false,
  linkedTriggers: '',
  content: '',
});
const emptyExample = (): ExampleDraft => ({ description: '', quote: '' });

export function CharacterEntryEditor({
  kind,
  path,
  source,
  readOnly,
  disabled,
  onChange,
  onEditingChange,
}: {
  kind: 'worldbook' | 'examples';
  path: string;
  source: string;
  readOnly: boolean;
  disabled: boolean;
  onChange: (source: string) => void;
  onEditingChange: (editing: boolean) => void;
}) {
  const [editing, setEditing] = useState<number | null>(null);
  const [worldbook, setWorldbook] = useState(emptyWorldbook);
  const [example, setExample] = useState(emptyExample);
  const [deleting, setDeleting] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [applying, setApplying] = useState(false);
  const applyingRef = useRef(false);
  const permanentId = useId();
  const worldbookFile = kind === 'worldbook' ? readWorldbook(source) : null;
  const exampleFile = kind === 'examples' ? readExamples(source) : null;
  const entries = kind === 'worldbook' ? worldbookFile?.entries : exampleFile?.entries;
  const finish = () => {
    setEditing(null);
    setError('');
    onEditingChange(false);
  };
  const begin = (index: number) => {
    if (kind === 'worldbook')
      setWorldbook(worldbookFile?.entries[index]?.value ?? emptyWorldbook());
    else setExample(exampleFile?.entries[index]?.value ?? emptyExample());
    setEditing(index);
    setDeleting(null);
    setError('');
    onEditingChange(true);
  };
  const apply = async () => {
    if (editing === null || applyingRef.current) return;
    applyingRef.current = true;
    setApplying(true);
    try {
      if (kind === 'worldbook' && worldbookFile) {
        if (!worldbook.name.trim() || !worldbook.content.trim())
          return setError('请填写条目名称和内容');
        if (
          !worldbook.permanent &&
          !worldbook.triggers.split(/[,，、]/).some((word) => word.trim() && word.trim() !== '无')
        )
          return setError('关键词触发的条目需要至少一个触发词');
        let id = worldbook.id;
        if (!id && editing < worldbookFile.entries.length) {
          const oldName = worldbookFile.entries[editing]!.value.name;
          try {
            const digest = await crypto.subtle.digest(
              'SHA-256',
              new TextEncoder().encode(`${path}\0${oldName}`),
            );
            id = [...new Uint8Array(digest)]
              .map((byte) => byte.toString(16).padStart(2, '0'))
              .join('')
              .slice(0, 32);
          } catch {
            return setError('无法保留原有条目标识，请稍后重试');
          }
        }
        if (!id) id = crypto.randomUUID();
        const formatted = writeWorldbookEntry({ ...worldbook, id });
        const checked = readWorldbook(formatted)?.entries[0]?.value;
        if (
          !checked ||
          checked.name !== worldbook.name.trim() ||
          checked.content !== worldbook.content.trim()
        )
          return setError('条目名称或内容无法按原样保存，请调整格式后重试');
        onChange(replaceEntry(worldbookFile, editing, formatted));
      } else if (kind === 'examples' && exampleFile) {
        if (!example.description.trim() || !example.quote.trim())
          return setError('请填写描述和原话');
        if (/[\n*]/.test(example.description)) return setError('描述不能包含换行或星号');
        onChange(replaceEntry(exampleFile, editing, writeExample(example)));
      }
      finish();
    } finally {
      applyingRef.current = false;
      setApplying(false);
    }
  };
  if (!entries)
    return (
      <p className="character-entry-note">
        此文件包含无法安全转换的内容，请使用代码视图编辑，原文会保留。
      </p>
    );
  return (
    <div className="character-entry-editor">
      <div className="character-entry-heading">
        <div>
          <strong>{kind === 'worldbook' ? '世界书条目' : '对话示例'}</strong>
          <p>{kind === 'worldbook' ? '按触发条件使用角色设定' : '用原话展示角色的表达方式'}</p>
        </div>
        {!readOnly && (
          <Button
            variant="outline"
            size="sm"
            disabled={disabled || editing !== null}
            onClick={() => begin(entries.length)}
          >
            <Plus aria-hidden="true" />
            {kind === 'worldbook' ? '新建条目' : '新建示例'}
          </Button>
        )}
      </div>
      {!entries.length && editing === null && (
        <p className="character-entry-empty">
          还没有{kind === 'worldbook' ? '条目' : '示例'}
          {readOnly ? '。' : '，点击上方按钮添加。'}
        </p>
      )}
      <div className="character-entry-list">
        {entries.map((part, index) => {
          const isWorldbook = kind === 'worldbook';
          const value = part.value;
          const title = 'name' in value ? value.name : value.description;
          const subtitle =
            'permanent' in value
              ? value.permanent
                ? '常驻'
                : `触发词：${value.triggers || '无'}`
              : value.quote;
          return (
            <div className="character-entry-row" key={`${index}-${title}`}>
              <div className="character-entry-copy">
                <strong>{title}</strong>
                <span>{subtitle}</span>
              </div>
              {!readOnly && (
                <div className="character-entry-actions">
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label={`编辑${isWorldbook ? '条目' : '示例'}：${title}`}
                    disabled={disabled || editing !== null}
                    onClick={() => begin(index)}
                  >
                    <Pencil aria-hidden="true" />
                  </Button>
                  {deleting === index ? (
                    <>
                      <Button
                        variant="destructive"
                        size="sm"
                        disabled={disabled}
                        onClick={() => {
                          if (
                            worldbookFile &&
                            worldbookFile.entries.length === 1 &&
                            worldbookFile.prefix.trim()
                          ) {
                            setError(
                              '此文件包含条目前的说明，请在代码视图中处理后再删除最后一个条目',
                            );
                            setDeleting(null);
                            return;
                          }
                          if (worldbookFile) onChange(replaceEntry(worldbookFile, index, ''));
                          else if (exampleFile) onChange(replaceEntry(exampleFile, index, ''));
                          setDeleting(null);
                        }}
                      >
                        确认删除
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setDeleting(null)}>
                        取消
                      </Button>
                    </>
                  ) : (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`删除${isWorldbook ? '条目' : '示例'}：${title}`}
                      disabled={disabled || editing !== null}
                      onClick={() => setDeleting(index)}
                    >
                      <Trash2 aria-hidden="true" />
                    </Button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {error && editing === null && (
        <p role="alert" className="character-library-error">
          {error}
        </p>
      )}
      {editing !== null && (
        <div className="character-entry-form">
          <h3>
            {editing === entries.length
              ? kind === 'worldbook'
                ? '新建条目'
                : '新建示例'
              : kind === 'worldbook'
                ? '编辑条目'
                : '编辑示例'}
          </h3>
          {kind === 'worldbook' ? (
            <>
              <label>
                条目名称
                <Input
                  value={worldbook.name}
                  disabled={disabled || applying}
                  maxLength={200}
                  onChange={(event) => setWorldbook({ ...worldbook, name: event.target.value })}
                />
              </label>
              <div className="character-entry-check">
                <label htmlFor={permanentId}>常驻</label>
                <Switch
                  id={permanentId}
                  disabled={disabled || applying}
                  checked={worldbook.permanent}
                  onCheckedChange={(permanent) => setWorldbook({ ...worldbook, permanent })}
                />
              </div>
              <label>
                触发词
                <Input
                  value={worldbook.triggers}
                  disabled={disabled || applying}
                  placeholder="多个触发词用逗号分隔"
                  onChange={(event) => setWorldbook({ ...worldbook, triggers: event.target.value })}
                />
              </label>
              <label>
                连带触发词（可选）
                <Input
                  value={worldbook.linkedTriggers}
                  disabled={disabled || applying}
                  placeholder="多个触发词用逗号分隔"
                  onChange={(event) =>
                    setWorldbook({ ...worldbook, linkedTriggers: event.target.value })
                  }
                />
              </label>
              <label>
                内容
                <Textarea
                  value={worldbook.content}
                  disabled={disabled || applying}
                  rows={6}
                  onChange={(event) => setWorldbook({ ...worldbook, content: event.target.value })}
                />
              </label>
            </>
          ) : (
            <>
              <label>
                描述
                <Input
                  value={example.description}
                  disabled={disabled || applying}
                  placeholder="例如：审美 / 粉色的爱"
                  maxLength={200}
                  onChange={(event) => setExample({ ...example, description: event.target.value })}
                />
              </label>
              <label>
                原话
                <Textarea
                  value={example.quote}
                  disabled={disabled || applying}
                  rows={5}
                  onChange={(event) => setExample({ ...example, quote: event.target.value })}
                />
              </label>
            </>
          )}
          {error && (
            <p role="alert" className="character-library-error">
              {error}
            </p>
          )}
          <div className="character-library-actions">
            <Button disabled={disabled || applying} onClick={() => void apply()}>
              {kind === 'worldbook' ? '完成条目' : '完成示例'}
            </Button>
            <Button variant="outline" disabled={disabled || applying} onClick={finish}>
              取消
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
