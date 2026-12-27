import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useCallback, useEffect, useMemo, useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Camera, Copy, Download, Ellipsis, Search, Trash2 } from 'lucide-react';
import type {
  CharacterDocument,
  CharacterLibraryApi,
  CharacterSummary,
} from '../../../../shared/contracts/character-library';
import {
  BLANK_CHARACTER_ID,
  characterExampleFiles,
} from '../../../../shared/contracts/character-library';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../../components/ui/tabs';
import {
  Dropdown,
  DropdownDivider,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from '../../components/ui/dropdown';
import { CharacterAvatar, characterAvatarUrl } from '../../components/character-avatar';
import { CharacterWorkIcon } from '../../components/character-work-icon';
import { CharacterFilesPanel, type CharacterNewFile } from './character-files-panel';
import { CharacterProfilePanel } from './character-profile-panel';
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

const ALL_WORKS = '';
const UNCATEGORIZED = '\0uncategorized';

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
  const [tab, setTab] = useState<'profile' | 'files'>('profile');
  const [newFiles, setNewFiles] = useState<CharacterNewFile[]>([]);
  const [filesKey, setFilesKey] = useState(0);
  const [entryEditing, setEntryEditing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(false);
  const [pendingLeave, setPendingLeave] = useState(false);
  const [query, setQuery] = useState('');
  const [workFilter, setWorkFilter] = useState(ALL_WORKS);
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
  /** 打开角色或载入新修订。`keepView` 用于保存后留在当前标签和文件。 */
  const openDocument = (value: CharacterDocument, keepView = false) => {
    setDocument(value);
    if (!keepView) {
      setTab('profile');
      setFilesKey((key) => key + 1);
    }
    setNewFiles([]);
    setEntryEditing(false);
    setDirty(false);
    setPendingDelete(false);
    setPendingLeave(false);
  };
  const closeDocument = () => {
    setDocument(null);
    setDirty(false);
    setEntryEditing(false);
    setPendingDelete(false);
    setPendingLeave(false);
    setNewFiles([]);
  };
  const requestClose = () => {
    if (dirty || entryEditing) setPendingLeave(true);
    else closeDocument();
  };
  const afterLibraryChange = async () => {
    await refresh();
    onChange();
  };
  const updateImmediately = (action: () => Promise<CharacterDocument | null>, message = '') =>
    run(async () => {
      const value = await action();
      if (!value) return;
      openDocument(value, true);
      await afterLibraryChange();
      if (message) setNotice(message);
    });
  const works = useMemo(() => {
    const byId = new Map<string, string>();
    let uncategorized = false;
    for (const character of characters) {
      if (character.builtin) continue;
      if (character.work) byId.set(character.work.id, character.work.name);
      else uncategorized = true;
    }
    return { list: [...byId].map(([id, name]) => ({ id, name })), uncategorized };
  }, [characters]);
  const visibleCharacters = useMemo(() => {
    const words = query.trim().toLowerCase();
    return characters.filter((character) => {
      if (workFilter === UNCATEGORIZED && (character.builtin || character.work)) return false;
      if (workFilter && workFilter !== UNCATEGORIZED && character.work?.id !== workFilter)
        return false;
      if (!words) return true;
      return [character.name, character.description, character.work?.name ?? '']
        .join('\n')
        .toLowerCase()
        .includes(words);
    });
  }, [characters, query, workFilter]);
  const locked = busy || dirty || entryEditing;
  const header = (
    <header className="settings-page-header character-library-heading">
      <div>
        <h1>{t('settings.characterCard')}</h1>
        <p className="text-ui-sm leading-relaxed">{t('settings.roleManagementDescription')}</p>
      </div>
      <div className="character-library-actions">
        <Button
          disabled={locked}
          variant="outline"
          onClick={() =>
            void run(async () => {
              const value = await services.characterLibrary({ type: 'create', name: '新角色' });
              openDocument(value);
              await afterLibraryChange();
            })
          }
        >
          {t('settings.characterCardNew')}
        </Button>
        <Button
          disabled={locked}
          onClick={() =>
            void run(async () => {
              const value = await services.importCharacterCard();
              if (value) {
                openDocument(value);
                await afterLibraryChange();
                setNotice('角色卡已导入；已有会话保留原版本');
              }
            })
          }
        >
          {t('settings.characterCardImport')}
        </Button>
      </div>
    </header>
  );
  const feedback = (
    <>
      {error && (
        <p role="alert" className="character-library-error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="character-library-notice">
          {notice}
        </p>
      )}
    </>
  );
  return (
    <section
      className="settings-page character-library-page"
      aria-label={t('settings.characterCard')}
    >
      <div className="settings-page-content character-library-content">
        {!document ? (
          <>
            {header}
            {feedback}
            <div className="character-library-toolbar">
              <div className="character-library-search">
                <ScrapbookIcon name="search-content" fallback={Search} />
                <Input
                  type="search"
                  aria-label="搜索角色"
                  placeholder="搜索角色、作品或简介"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
              {works.list.length > 0 && (
                <div className="character-library-works" role="group" aria-label="按作品筛选">
                  {[
                    { id: ALL_WORKS, name: '全部' },
                    ...works.list,
                    ...(works.uncategorized ? [{ id: UNCATEGORIZED, name: '未分类' }] : []),
                  ].map((work) => (
                    <Button
                      key={work.id}
                      size="xs"
                      variant={workFilter === work.id ? 'secondary' : 'ghost'}
                      aria-pressed={workFilter === work.id}
                      onClick={() => setWorkFilter(work.id)}
                    >
                      {work.name}
                    </Button>
                  ))}
                </div>
              )}
            </div>
            {visibleCharacters.length ? (
              <div className="character-library-grid">
                {visibleCharacters.map((character) => (
                  <CharacterTile
                    services={services}
                    key={character.characterId}
                    character={character}
                    onClick={() => {
                      if (busy) return;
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
            ) : (
              characters.length > 0 && (
                <p className="character-library-empty">没有符合条件的角色。</p>
              )
            )}
          </>
        ) : (
          <div className="character-document">
            <Button
              variant="ghost"
              size="sm"
              className="character-document-back"
              disabled={busy}
              onClick={requestClose}
            >
              <ArrowLeft aria-hidden="true" />
              {t('settings.characterCard')}
            </Button>
            {pendingLeave && (
              <div className="character-delete-confirm" role="alert">
                <p>有未保存的修改，离开后会丢失。</p>
                <Button variant="outline" size="sm" onClick={() => setPendingLeave(false)}>
                  继续编辑
                </Button>
                <Button variant="destructive" size="sm" onClick={closeDocument}>
                  放弃并离开
                </Button>
              </div>
            )}
            <div className="character-document-hero">
              <div className="character-document-portrait">
                <span className="character-document-cover">
                  {document.cover ? (
                    <img src={document.cover} alt="" draggable={false} />
                  ) : (
                    <CharacterAvatar
                      src={characterAvatarUrl({ mode: 'custom', avatar: document.avatar })}
                      className="character-avatar"
                    />
                  )}
                  {!document.builtin && (
                    <button
                      type="button"
                      className="character-document-image-action"
                      aria-label="更换封面"
                      title="更换封面（3:4）"
                      disabled={locked}
                      onClick={() =>
                        void updateImmediately(
                          () =>
                            services.chooseCharacterImage({
                              characterId: document.characterId,
                              expectedRevision: document.revision,
                              role: 'cover',
                            }),
                          '封面已更新为 3:4',
                        )
                      }
                    >
                      <Camera aria-hidden="true" />
                    </button>
                  )}
                </span>
                <span className="character-document-avatar">
                  <CharacterAvatar
                    src={characterAvatarUrl({ mode: 'custom', avatar: document.avatar })}
                    className="character-avatar"
                  />
                  {!document.builtin && (
                    <button
                      type="button"
                      className="character-document-image-action"
                      aria-label="更换头像"
                      title="更换头像（1:1）"
                      disabled={locked}
                      onClick={() =>
                        void updateImmediately(
                          () =>
                            services.chooseCharacterImage({
                              characterId: document.characterId,
                              expectedRevision: document.revision,
                              role: 'avatar',
                            }),
                          '头像已更新为 1:1',
                        )
                      }
                    >
                      <Camera aria-hidden="true" />
                    </button>
                  )}
                </span>
              </div>
              <div className="character-document-title">
                <h2>{document.name || '未命名角色'}</h2>
                {!document.builtin && (
                  <span className="character-tile-work">
                    <CharacterWorkIcon services={services} workId={document.work?.id} />
                    {document.work?.name ?? '未分类'}
                  </span>
                )}
                <p className="character-document-meta">
                  版本 {document.version} · 修订 {document.revision} · {document.entryCount}{' '}
                  个世界书条目
                  {document.builtin && ' · 内置'}
                </p>
                {document.description && (
                  <p className="character-document-description">{document.description}</p>
                )}
              </div>
              <div className="character-library-actions character-document-actions">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={locked}
                  onClick={() =>
                    void run(async () => {
                      if (await services.exportCharacterCard(document.characterId))
                        setNotice('角色卡已导出');
                    })
                  }
                >
                  <Download aria-hidden="true" />
                  导出
                </Button>
                <Dropdown>
                  <DropdownTrigger
                    className="character-document-more"
                    aria-label="更多操作"
                    isDisabled={locked}
                  >
                    <Ellipsis aria-hidden="true" />
                  </DropdownTrigger>
                  <DropdownMenu aria-label="更多操作" placement="bottom end">
                    <DropdownItem
                      id="duplicate"
                      textValue="复制为新角色"
                      onAction={() =>
                        void run(async () => {
                          const value = await services.characterLibrary({
                            type: 'duplicate',
                            characterId: document.characterId,
                          });
                          openDocument(value);
                          await afterLibraryChange();
                          setNotice('已复制为独立角色，可以编辑');
                        })
                      }
                    >
                      <ScrapbookIcon
                        name="copy-message"
                        fallback={Copy}
                        aria-hidden="true"
                        className="size-icon-md"
                      />
                      复制为新角色
                    </DropdownItem>
                    {document.characterId !== BLANK_CHARACTER_ID && <DropdownDivider />}
                    {document.characterId !== BLANK_CHARACTER_ID && (
                      <DropdownItem
                        id="delete"
                        textValue="删除"
                        className="character-document-danger"
                        onAction={() => setPendingDelete(true)}
                      >
                        <ScrapbookIcon
                          name="delete-file"
                          fallback={Trash2}
                          className="size-icon-md"
                        />
                        删除
                      </DropdownItem>
                    )}
                  </DropdownMenu>
                </Dropdown>
              </div>
            </div>
            {pendingDelete && (
              <div className="character-delete-confirm" role="alert">
                <p>删除“{document.name}”？关联会话和历史会保留，之后使用空白助手。</p>
                <Button variant="outline" disabled={busy} onClick={() => setPendingDelete(false)}>
                  取消
                </Button>
                <Button
                  variant="destructive"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await services.characterLibrary({
                        type: 'delete',
                        characterId: document.characterId,
                      });
                      closeDocument();
                      await afterLibraryChange();
                    })
                  }
                >
                  确认删除
                </Button>
              </div>
            )}
            {feedback}
            <Tabs
              value={tab}
              onValueChange={(value) => setTab(value === 'files' ? 'files' : 'profile')}
              className="character-document-tabs"
            >
              <TabsList variant="line" className="character-document-tablist">
                <TabsTrigger value="profile" disabled={entryEditing}>
                  资料
                </TabsTrigger>
                <TabsTrigger value="files" disabled={entryEditing}>
                  设定
                </TabsTrigger>
              </TabsList>
              <TabsContent value="profile">
                <CharacterProfilePanel
                  document={document}
                  busy={busy}
                  locked={dirty || entryEditing}
                  onFieldChange={(field, value) => {
                    setDocument({ ...document, [field]: value });
                    setDirty(true);
                  }}
                  onAddReference={() =>
                    void updateImmediately(() =>
                      services.chooseCharacterImage({
                        characterId: document.characterId,
                        expectedRevision: document.revision,
                        role: 'reference',
                      }),
                    )
                  }
                  onRemoveReference={(path) =>
                    void updateImmediately(() =>
                      services.characterLibrary({
                        type: 'remove-reference-image',
                        characterId: document.characterId,
                        expectedRevision: document.revision,
                        path,
                      }),
                    )
                  }
                />
              </TabsContent>
              <TabsContent value="files" forceMount className="character-document-files-tab">
                <CharacterFilesPanel
                  key={`${document.characterId}:${filesKey}`}
                  document={document}
                  busy={busy}
                  entryEditing={entryEditing}
                  onEntryEditingChange={setEntryEditing}
                  onTextChange={(path, content) => {
                    setDocument({ ...document, texts: { ...document.texts, [path]: content } });
                    setDirty(true);
                  }}
                  onCreateFile={({ path, kind }) => {
                    const manifest = structuredClone(document.manifest);
                    if (manifest.prompts)
                      (kind === 'worldbook'
                        ? manifest.prompts.worldbooks
                        : manifest.prompts.fixed
                      ).push(path);
                    else
                      manifest.files.push({
                        path,
                        role: kind === 'worldbook' ? 'worldbook' : 'fixed',
                      });
                    if (kind === 'examples')
                      manifest.extensions['limea.dialogueExamples'] = [
                        ...characterExampleFiles(manifest),
                        path,
                      ];
                    setDocument({
                      ...document,
                      manifest,
                      texts: { ...document.texts, [path]: '' },
                    });
                    setNewFiles([...newFiles, { path, kind }]);
                    setError('');
                    setDirty(true);
                  }}
                />
              </TabsContent>
            </Tabs>
            {!document.builtin && (dirty || entryEditing) && (
              <div className="character-save-bar" role="region" aria-label="未保存的修改">
                <p>
                  {entryEditing
                    ? '先完成或取消正在编辑的条目，再保存修订。'
                    : '有未保存的修改。保存为新修订后，已有会话保持原版本。'}
                </p>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy || entryEditing || !dirty}
                  onClick={() =>
                    void run(async () =>
                      openDocument(
                        await services.characterLibrary({
                          type: 'get',
                          characterId: document.characterId,
                        }),
                        true,
                      ),
                    )
                  }
                >
                  放弃修改
                </Button>
                <Button
                  size="sm"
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
                      openDocument(value, true);
                      await afterLibraryChange();
                      setNotice('已保存新修订，已有会话可以手动升级');
                    })
                  }
                >
                  保存新修订
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
