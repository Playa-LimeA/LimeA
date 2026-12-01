import { Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FileText, Plus } from 'lucide-react';
import type { CharacterDocument } from '../../../../shared/contracts/character-library';
import {
  characterDeclaredFiles,
  characterExampleFiles,
} from '../../../../shared/contracts/character-library';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { MarkdownViewToggle } from '../../components/markdown-view-toggle';
import { AssistantMarkdown } from '../chat/assistant-markdown';
import { CharacterEntryEditor } from './character-entry-editor';

export type CharacterFileKind = 'fixed' | 'worldbook' | 'examples';
export interface CharacterNewFile {
  path: string;
  kind: CharacterFileKind;
}

const groups = [
  { kind: 'fixed', title: '固定提示词' },
  { kind: 'worldbook', title: '世界书' },
  { kind: 'examples', title: '对话示例' },
  { kind: 'other', title: '其他文件' },
] as const;

const isValidFileName = (name: string) =>
  !!name &&
  name.length <= 120 &&
  !/[\\/:*?"<>|]/.test(name) &&
  ![...name].some((character) => character.charCodeAt(0) < 32) &&
  !/[ .]$/.test(name) &&
  !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);

/** 角色卡「设定」标签：左侧按用途分组的文件，右侧为当前文件的编辑器。文件草稿由上层持有。 */
export function CharacterFilesPanel({
  document,
  busy,
  entryEditing,
  onEntryEditingChange,
  onTextChange,
  onCreateFile,
}: {
  document: CharacterDocument;
  busy: boolean;
  entryEditing: boolean;
  onEntryEditingChange: (editing: boolean) => void;
  onTextChange: (path: string, content: string) => void;
  onCreateFile: (file: CharacterNewFile) => void;
}) {
  const { t } = useTranslation('shell');
  const [selected, setSelected] = useState('');
  const [listOverride, setListOverride] = useState<{ path: string; list: boolean }>();
  const [markdownMode, setMarkdownMode] = useState<'preview' | 'code'>('code');
  const [creatingKind, setCreatingKind] = useState<CharacterFileKind | null>(null);
  const [fileName, setFileName] = useState('');
  const [createError, setCreateError] = useState('');
  const files = characterDeclaredFiles(document.manifest).filter(
    (file) => file.path in document.texts,
  );
  const examples = characterExampleFiles(document.manifest);
  const kindOf = (file: (typeof files)[number]) =>
    file.role === 'worldbook'
      ? 'worldbook'
      : file.role === 'voiceExamples' || examples.includes(file.path)
        ? 'examples'
        : ['fixed', 'system', 'soul'].includes(file.role)
          ? 'fixed'
          : 'other';
  const active = files.find((file) => file.path === selected) ?? files[0];
  const activeFile = active?.path ?? '';
  const entryKind = active && kindOf(active);
  const canList = entryKind === 'worldbook' || entryKind === 'examples';
  const listMode = canList && (listOverride?.path === activeFile ? listOverride.list : true);
  const isMarkdown = /\.(?:md|markdown|mdown|mkd|mkdn)$/i.test(activeFile);
  const previewing = !listMode && isMarkdown && markdownMode === 'preview';
  const fileLabel = (file: (typeof files)[number]) => {
    const name = file.path.split('/').at(-1) ?? file.path;
    const sameName = files.filter(
      (other) =>
        kindOf(other) === kindOf(file) &&
        other.path.split('/').at(-1)?.toLowerCase() === name.toLowerCase(),
    );
    return sameName.length > 1
      ? `${name} (${sameName.findIndex((other) => other.path === file.path) + 1})`
      : name;
  };
  const cancelCreate = () => {
    setCreatingKind(null);
    setFileName('');
    setCreateError('');
  };
  const createFile = () => {
    if (!creatingKind) return;
    const name = fileName.trim().normalize('NFC');
    if (!isValidFileName(name)) {
      setCreateError('请输入有效的文件名，不能包含路径或特殊字符');
      return;
    }
    const path = `${creatingKind === 'worldbook' ? 'worldbook' : 'prompts'}/${/\.md$/i.test(name) ? name : `${name}.md`}`;
    if (files.some((file) => file.path.toLowerCase() === path.toLowerCase())) {
      setCreateError('文件名已存在');
      return;
    }
    onCreateFile({ path, kind: creatingKind });
    setSelected(path);
    setListOverride(undefined);
    setMarkdownMode('code');
    cancelCreate();
  };
  return (
    <div className="character-files">
      <nav className="character-file-groups" aria-label="角色卡文件">
        {groups.map(({ kind, title }) => {
          const group = files.filter((file) => kindOf(file) === kind);
          if (kind === 'other' && !group.length) return null;
          return (
            <section className="character-file-group" key={kind} aria-label={title}>
              <div className="character-file-group-heading">
                <strong>{title}</strong>
                {kind !== 'other' && !document.builtin && (
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-label="新建文件"
                    title={`新建${title}文件`}
                    disabled={busy || entryEditing}
                    onClick={() => {
                      setCreatingKind(kind);
                      setFileName('');
                      setCreateError('');
                    }}
                  >
                    <Plus aria-hidden="true" />
                  </Button>
                )}
              </div>
              {group.length ? (
                <div className="character-file-list">
                  {group.map((file) => (
                    <button
                      type="button"
                      key={file.path}
                      className="character-file-item"
                      data-character-file={file.path}
                      aria-pressed={activeFile === file.path}
                      disabled={busy || entryEditing}
                      onClick={() => setSelected(file.path)}
                    >
                      <span>{fileLabel(file)}</span>
                    </button>
                  ))}
                </div>
              ) : (
                creatingKind !== kind && <p className="character-file-empty">暂无文件</p>
              )}
              {creatingKind === kind && (
                <div className="character-file-create">
                  <Input
                    autoFocus
                    aria-label={`${title}文件名`}
                    placeholder="输入文件名"
                    value={fileName}
                    maxLength={120}
                    onChange={(event) => setFileName(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        createFile();
                      }
                      if (event.key === 'Escape') cancelCreate();
                    }}
                  />
                  {createError && (
                    <p role="alert" className="character-library-error">
                      {createError}
                    </p>
                  )}
                  <div className="character-file-create-actions">
                    <Button size="xs" onClick={createFile}>
                      创建
                    </Button>
                    <Button size="xs" variant="ghost" onClick={cancelCreate}>
                      取消
                    </Button>
                  </div>
                </div>
              )}
            </section>
          );
        })}
      </nav>
      <div className="character-file-main">
        {active ? (
          <>
            <div className="character-file-select">
              <span className="character-current-file">{fileLabel(active)}</span>
              {canList && (
                <Button
                  size="xs"
                  variant={listMode ? 'secondary' : 'ghost'}
                  disabled={entryEditing}
                  onClick={() => setListOverride({ path: activeFile, list: true })}
                >
                  列表
                </Button>
              )}
              {isMarkdown && (
                <MarkdownViewToggle
                  className="character-markdown-toggle"
                  label={`${t('settings.roleManagement')} · ${t('files.markdownView')}`}
                  value={listMode ? '' : markdownMode}
                  disabled={entryEditing}
                  onValueChange={(value) => {
                    setMarkdownMode(value);
                    setListOverride({ path: activeFile, list: false });
                  }}
                />
              )}
            </div>
            {listMode && (entryKind === 'worldbook' || entryKind === 'examples') && (
              <CharacterEntryEditor
                key={`${document.characterId}:${document.revision}:${activeFile}`}
                kind={entryKind}
                path={activeFile}
                source={document.texts[activeFile] ?? ''}
                readOnly={document.builtin}
                disabled={busy}
                onEditingChange={onEntryEditingChange}
                onChange={(content) => onTextChange(activeFile, content)}
              />
            )}
            <Textarea
              aria-label="角色卡文件内容"
              className="character-document-editor"
              style={{ display: previewing || listMode ? 'none' : undefined }}
              value={document.texts[activeFile] ?? ''}
              readOnly={document.builtin}
              disabled={busy}
              maxLength={1024 * 1024}
              onChange={(event) => onTextChange(activeFile, event.target.value)}
            />
            {previewing && (
              <div
                className="character-document-preview chat-assistant-content"
                role="region"
                aria-label={t('files.previewMode')}
              >
                <Suspense fallback={<div role="status">{t('files.loading')}</div>}>
                  <AssistantMarkdown content={document.texts[activeFile] ?? ''} streaming={false} />
                </Suspense>
              </div>
            )}
          </>
        ) : (
          <div className="character-file-placeholder">
            <FileText aria-hidden="true" />
            <p>
              {document.builtin
                ? '这个角色没有可查看的文件。'
                : '还没有文件。在左侧分组旁点击“+”新建固定提示词、世界书或对话示例。'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
