import { Suspense, useCallback, useEffect, useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  CharacterDocument,
  CharacterLibraryApi,
  CharacterSummary,
} from '../../../../shared/contracts/character-library';
import {
  BLANK_CHARACTER_ID,
  CHARACTER_IMAGE_REFERENCE_LIMIT,
  characterDeclaredFiles,
  characterExampleFiles,
} from '../../../../shared/contracts/character-library';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Textarea } from '../../components/ui/textarea';
import { CharacterAvatar, characterAvatarUrl } from '../../components/character-avatar';
import { MarkdownViewToggle } from '../../components/markdown-view-toggle';
import { AssistantMarkdown } from '../chat/assistant-markdown';
import { CharacterEntryEditor } from './character-entry-editor';
import { CharacterSpeechBinding } from './character-speech-binding';
import { CharacterWorkIcon } from '../../components/character-work-icon';
import './character-library.css';

export function CharacterTile({
  character,
  selected,
  variant = 'library',
  services,
  ...buttonProps
}: {
  character: CharacterSummary;
  selected?: boolean;
  variant?: 'library' | 'carousel';
  services?: CharacterLibraryApi;
} & Omit<ComponentProps<'button'>, 'children' | 'className'>) {
  return (
    <button
      {...buttonProps}
      type="button"
      className={`character-tile${variant === 'carousel' ? ' character-tile-carousel' : ''}`}
      aria-pressed={selected}
    >
      <span className="character-tile-art">
        {character.cover ? (
          <img src={character.cover} alt="" draggable={false} />
        ) : (
          <CharacterAvatar
            src={characterAvatarUrl({ mode: 'custom', avatar: character.avatar })}
            className="character-avatar"
          />
        )}
      </span>
      <span className="character-tile-name">{character.name}</span>
      {variant === 'library' && !character.builtin && services && (
        <span className="character-tile-work">
          <CharacterWorkIcon services={services} workId={character.work?.id} />
          {character.work?.name ?? '未分类'}
        </span>
      )}
      {variant === 'library' && (
        <span className="character-tile-description">{character.description || '自定义角色'}</span>
      )}
    </button>
  );
}
export function CharacterLibraryPage({
  services,
  onChange,
  onSavingChange,
  refreshRevision,
}: {
  services: CharacterLibraryApi;
  onChange: () => void;
  onSavingChange: (value: boolean) => void;
  refreshRevision: number;
}) {
  const { t } = useTranslation('shell');
  const [characters, setCharacters] = useState<CharacterSummary[]>([]);
  const [document, setDocument] = useState<CharacterDocument | null>(null);
  const [activeFile, setActiveFile] = useState('');
  const [markdownMode, setMarkdownMode] = useState<'preview' | 'code'>('code');
  const [listMode, setListMode] = useState(false);
  const [newFiles, setNewFiles] = useState<
    Array<{ path: string; kind: 'fixed' | 'worldbook' | 'examples' }>
  >([]);
  const [creatingKind, setCreatingKind] = useState<'fixed' | 'worldbook' | 'examples' | null>(null);
  const [fileName, setFileName] = useState('');
  const [entryEditing, setEntryEditing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(false);
  const refresh = useCallback(
    async () => setCharacters(await services.characterLibrary({ type: 'list' })),
    [services],
  );
  useEffect(() => {
    let alive = true;
    void services
      .characterLibrary({ type: 'list' })
      .then((value) => {
        if (alive) setCharacters(value);
      })
      .catch((cause) => {
        if (alive) setError(String(cause));
      });
    return () => {
      alive = false;
    };
  }, [services, refreshRevision]);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    onSavingChange(true);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
      onSavingChange(false);
    }
  };
  const openDocument = (value: CharacterDocument) => {
    setDocument(value);
    const first = characterDeclaredFiles(value.manifest).find((file) => file.path in value.texts);
    setActiveFile(first?.path ?? '');
    setListMode(
      first?.role === 'worldbook' ||
        first?.role === 'voiceExamples' ||
        characterExampleFiles(value.manifest).includes(first?.path ?? ''),
    );
    setNewFiles([]);
    setCreatingKind(null);
    setEntryEditing(false);
    setDirty(false);
    setPendingDelete(false);
  };
  const updateReferenceImages = (action: () => Promise<CharacterDocument | null>) =>
    run(async () => {
      const value = await action();
      if (!value) return;
      setDocument(value);
      await refresh();
      onChange();
    });
  const isMarkdown = /\.(?:md|markdown|mdown|mkd|mkdn)$/i.test(activeFile);
  const previewing = !listMode && isMarkdown && markdownMode === 'preview';
  const files = document
    ? characterDeclaredFiles(document.manifest).filter((file) => file.path in document.texts)
    : [];
  const examples = document ? characterExampleFiles(document.manifest) : [];
  const kindOf = (file: (typeof files)[number]) =>
    file.role === 'worldbook'
      ? 'worldbook'
      : file.role === 'voiceExamples' || examples.includes(file.path)
        ? 'examples'
        : ['fixed', 'system', 'soul'].includes(file.role)
          ? 'fixed'
          : 'other';
  const activeKind = files.find((file) => file.path === activeFile);
  const entryKind = activeKind && kindOf(activeKind);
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
  const selectFile = (file: (typeof files)[number]) => {
    setActiveFile(file.path);
    setListMode(kindOf(file) === 'worldbook' || kindOf(file) === 'examples');
  };
  const createFile = () => {
    if (!document || !creatingKind) return;
    const name = fileName.trim().normalize('NFC');
    if (
      !name ||
      name.length > 120 ||
      /[\\/:*?"<>|]/.test(name) ||
      [...name].some((character) => character.charCodeAt(0) < 32) ||
      /[ .]$/.test(name) ||
      /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
    ) {
      setError('请输入有效的文件名，不能包含路径或特殊字符');
      return;
    }
    const path = `${creatingKind === 'worldbook' ? 'worldbook' : 'prompts'}/${/\.md$/i.test(name) ? name : `${name}.md`}`;
    if (files.some((file) => file.path.toLowerCase() === path.toLowerCase())) {
      setError('文件名已存在');
      return;
    }
    const manifest = structuredClone(document.manifest);
    if (manifest.prompts)
      (creatingKind === 'worldbook' ? manifest.prompts.worldbooks : manifest.prompts.fixed).push(
        path,
      );
    else manifest.files.push({ path, role: creatingKind === 'worldbook' ? 'worldbook' : 'fixed' });
    if (creatingKind === 'examples')
      manifest.extensions['limea.dialogueExamples'] = [...characterExampleFiles(manifest), path];
    setDocument({ ...document, manifest, texts: { ...document.texts, [path]: '' } });
    setNewFiles([...newFiles, { path, kind: creatingKind }]);
    setActiveFile(path);
    setListMode(creatingKind !== 'fixed');
    setMarkdownMode('code');
    setCreatingKind(null);
    setFileName('');
    setError('');
    setDirty(true);
  };
  return (
    <section
      className="settings-page character-library-page"
      aria-label={t('settings.characterCard')}
    >
      <div className="settings-page-content character-library-content">
        <header className="settings-page-header character-library-heading">
          <div>
            <h1>{t('settings.characterCard')}</h1>
            <p className="text-ui-sm leading-relaxed">{t('settings.roleManagementDescription')}</p>
          </div>
          <div className="character-library-actions">
            <Button
              disabled={busy || dirty || entryEditing}
              variant="outline"
              onClick={() =>
                void run(async () => {
                  const value = await services.characterLibrary({ type: 'create', name: '新角色' });
                  openDocument(value);
                  await refresh();
                  onChange();
                })
              }
            >
              {t('settings.characterCardNew')}
            </Button>
            <Button
              disabled={busy || dirty || entryEditing}
              onClick={() =>
                void run(async () => {
                  const value = await services.importCharacterCard();
                  if (value) {
                    openDocument(value);
                    await refresh();
                    onChange();
                    setNotice('角色卡已导入；已有会话保留原版本');
                  }
                })
              }
            >
              {t('settings.characterCardImport')}
            </Button>
          </div>
        </header>
        {error && (
          <p role="alert" className="character-library-error">
            {error}
          </p>
        )}
        {notice && <p role="status">{notice}</p>}
        <div className="character-library-grid">
          {characters.map((character) => (
            <CharacterTile
              services={services}
              key={character.characterId}
              character={character}
              selected={document?.characterId === character.characterId}
              onClick={() => {
                if (busy || dirty || entryEditing) return;
                void run(async () =>
                  openDocument(
                    await services.characterLibrary({
                      type: 'get',
                      characterId: character.characterId,
                    }),
                  ),
                );
              }}
            />
          ))}
        </div>
        {document && (
          <div className="character-document">
            <div className="character-library-heading">
              <div>
                <h2>{document.name}</h2>
                <p>
                  版本 {document.version} · 修订 {document.revision} · {document.entryCount}{' '}
                  个世界书条目
                </p>
              </div>
              <div className="character-library-actions">
                <Button
                  variant="outline"
                  disabled={busy || dirty || entryEditing}
                  onClick={() =>
                    void run(async () => {
                      const value = await services.characterLibrary({
                        type: 'duplicate',
                        characterId: document.characterId,
                      });
                      openDocument(value);
                      await refresh();
                      onChange();
                      setNotice('已复制为独立角色，可以编辑');
                    })
                  }
                >
                  复制为新角色
                </Button>

                <Button
                  variant="outline"
                  disabled={busy || dirty || entryEditing}
                  onClick={() =>
                    void run(async () => {
                      if (await services.exportCharacterCard(document.characterId))
                        setNotice('角色卡已导出');
                    })
                  }
                >
                  导出
                </Button>
                {document.characterId !== BLANK_CHARACTER_ID && (
                  <Button
                    variant="outline"
                    disabled={busy || dirty || entryEditing}
                    onClick={() => setPendingDelete(true)}
                  >
                    删除
                  </Button>
                )}
              </div>
            </div>
            {pendingDelete && (
              <div className="character-delete-confirm" role="alert">
                <p>删除“{document.name}”？关联会话和历史会保留，之后使用空白助手。</p>
                <Button variant="outline" disabled={busy} onClick={() => setPendingDelete(false)}>
                  取消
                </Button>
                <Button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await services.characterLibrary({
                        type: 'delete',
                        characterId: document.characterId,
                      });
                      setDocument(null);
                      setPendingDelete(false);
                      await refresh();
                      onChange();
                    })
                  }
                >
                  确认删除
                </Button>
              </div>
            )}
            {!document.builtin && (
              <div className="character-library-actions">
                {(['avatar', 'cover'] as const).map((role) => (
                  <Button
                    key={role}
                    variant="outline"
                    disabled={busy || dirty || entryEditing}
                    onClick={() =>
                      void run(async () => {
                        const value = await services.chooseCharacterImage({
                          characterId: document.characterId,
                          expectedRevision: document.revision,
                          role,
                        });
                        if (value) {
                          openDocument(value);
                          await refresh();
                          onChange();
                          setNotice(role === 'avatar' ? '头像已更新为 1:1' : '封面已更新为 3:4');
                        }
                      })
                    }
                  >
                    {role === 'avatar' ? '更换头像' : '更换封面'}
                  </Button>
                ))}
              </div>
            )}
            {!document.builtin && (
              <div className="character-document-fields">
                <label>
                  名称
                  <input
                    value={document.name}
                    maxLength={80}
                    disabled={busy}
                    onChange={(e) => {
                      setDocument({ ...document, name: e.target.value });
                      setDirty(true);
                    }}
                  />
                </label>
                <label>
                  简介
                  <input
                    value={document.description}
                    maxLength={2000}
                    disabled={busy}
                    onChange={(e) => {
                      setDocument({ ...document, description: e.target.value });
                      setDirty(true);
                    }}
                  />
                </label>
              </div>
            )}
            {!document.builtin && (
              <section
                className="character-reference-images"
                aria-labelledby="character-reference-images-heading"
              >
                <div className="character-file-group-heading">
                  <h3 id="character-reference-images-heading">
                    {t('settings.characterReferenceImages')}
                  </h3>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={
                      busy ||
                      dirty ||
                      entryEditing ||
                      document.referenceImages.length >= CHARACTER_IMAGE_REFERENCE_LIMIT
                    }
                    onClick={() =>
                      void updateReferenceImages(() =>
                        services.chooseCharacterImage({
                          characterId: document.characterId,
                          expectedRevision: document.revision,
                          role: 'reference',
                        }),
                      )
                    }
                  >
                    {t('settings.characterAddReferenceImages')}
                  </Button>
                </div>
                <p>
                  {t('settings.characterReferenceImagesDescription', {
                    count: CHARACTER_IMAGE_REFERENCE_LIMIT,
                  })}
                </p>
                {document.referenceImages.length > 0 && (
                  <ul>
                    {document.referenceImages.map(({ path, name, preview }) => (
                      <li key={path}>
                        <img src={preview} alt="" />
                        <span title={name}>{name}</span>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy || dirty || entryEditing}
                          aria-label={t('settings.characterRemoveReferenceImageNamed', { name })}
                          onClick={() =>
                            void updateReferenceImages(() =>
                              services.characterLibrary({
                                type: 'remove-reference-image',
                                characterId: document.characterId,
                                expectedRevision: document.revision,
                                path,
                              }),
                            )
                          }
                        >
                          {t('settings.characterRemoveReferenceImage')}
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
            <CharacterSpeechBinding key={document.characterId} characterId={document.characterId} />
            <div className="character-file-groups" aria-label="角色卡文件">
              {(['fixed', 'worldbook', 'examples', 'other'] as const).map((kind) => {
                const group = files.filter((file) => kindOf(file) === kind);
                if (kind === 'other' && !group.length) return null;
                const title = {
                  fixed: '固定提示词',
                  worldbook: '世界书',
                  examples: '对话示例',
                  other: '其他文件',
                }[kind];
                return (
                  <section className="character-file-group" key={kind} aria-label={title}>
                    <div className="character-file-group-heading">
                      <strong>{title}</strong>
                      {kind !== 'other' && !document.builtin && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy || entryEditing}
                          onClick={() => {
                            setCreatingKind(kind);
                            setFileName('');
                            setError('');
                          }}
                        >
                          新建文件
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
                            onClick={() => selectFile(file)}
                          >
                            <span>{fileLabel(file)}</span>
                          </button>
                        ))}
                      </div>
                    ) : (
                      <p className="character-file-empty">暂无文件</p>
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
                            if (event.key === 'Escape') setCreatingKind(null);
                          }}
                        />
                        <Button size="sm" onClick={createFile}>
                          创建
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setCreatingKind(null)}>
                          取消
                        </Button>
                      </div>
                    )}
                  </section>
                );
              })}
            </div>
            {activeFile && (
              <div className="character-file-select">
                <span className="character-current-file">
                  {activeKind ? fileLabel(activeKind) : ''}
                </span>
                {(entryKind === 'worldbook' || entryKind === 'examples') && (
                  <Button
                    size="xs"
                    variant={listMode ? 'secondary' : 'ghost'}
                    disabled={entryEditing}
                    onClick={() => setListMode(true)}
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
                      setListMode(false);
                    }}
                  />
                )}
              </div>
            )}
            {activeFile && (
              <>
                {listMode && (entryKind === 'worldbook' || entryKind === 'examples') && (
                  <CharacterEntryEditor
                    key={`${document.characterId}:${document.revision}:${activeFile}`}
                    kind={entryKind}
                    path={activeFile}
                    source={document.texts[activeFile] ?? ''}
                    readOnly={document.builtin}
                    disabled={busy}
                    onEditingChange={setEntryEditing}
                    onChange={(content) => {
                      setDocument({
                        ...document,
                        texts: { ...document.texts, [activeFile]: content },
                      });
                      setDirty(true);
                    }}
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
                  onChange={(e) => {
                    setDocument({
                      ...document,
                      texts: { ...document.texts, [activeFile]: e.target.value },
                    });
                    setDirty(true);
                  }}
                />
                {previewing && (
                  <div
                    className="character-document-preview chat-assistant-content"
                    role="region"
                    aria-label={t('files.previewMode')}
                  >
                    <Suspense fallback={<div role="status">{t('files.loading')}</div>}>
                      <AssistantMarkdown
                        content={document.texts[activeFile] ?? ''}
                        streaming={false}
                      />
                    </Suspense>
                  </div>
                )}
              </>
            )}
            <p className="character-document-help">
              {document.builtin
                ? '内置角色可导出查看。'
                : '文件和条目修改会在保存新修订后生效，已有会话保持原版本。'}
            </p>
            {!document.builtin && (
              <div className="character-library-actions">
                <Button
                  disabled={busy || entryEditing || !dirty || !document.name.trim()}
                  onClick={() =>
                    void run(async () => {
                      const value = await services.characterLibrary({
                        type: 'save',
                        characterId: document.characterId,
                        expectedRevision: document.revision,
                        name: document.name,
                        description: document.description,
                        texts: document.texts,
                        newFiles,
                      });
                      const file = activeFile;
                      openDocument(value);
                      setActiveFile(file);
                      setListMode(listMode);
                      await refresh();
                      onChange();
                      setNotice('已保存新修订，已有会话可以手动升级');
                    })
                  }
                >
                  保存新修订
                </Button>
                <Button
                  variant="outline"
                  disabled={busy || entryEditing || !dirty}
                  onClick={() =>
                    void run(async () =>
                      openDocument(
                        await services.characterLibrary({
                          type: 'get',
                          characterId: document.characterId,
                        }),
                      ),
                    )
                  }
                >
                  放弃修改
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
