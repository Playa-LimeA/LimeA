import { useCallback, useEffect, useState, type ComponentProps } from 'react';
import type {
  CharacterDocument,
  CharacterLibraryApi,
  CharacterSummary,
} from '../../../../shared/contracts/character-library';
import {
  BLANK_CHARACTER_ID,
  characterDeclaredFiles,
} from '../../../../shared/contracts/character-library';
import { Button } from '../../components/ui/button';
import { Select } from '../../components/ui/select';
import { Textarea } from '../../components/ui/textarea';
import { CharacterAvatar, characterAvatarUrl } from '../../components/character-avatar';
import './character-library.css';

export function CharacterTile({
  character,
  selected,
  variant = 'library',
  ...buttonProps
}: {
  character: CharacterSummary;
  selected?: boolean;
  variant?: 'library' | 'carousel';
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
}: {
  services: CharacterLibraryApi;
  onChange: () => void;
  onSavingChange: (value: boolean) => void;
}) {
  const [characters, setCharacters] = useState<CharacterSummary[]>([]);
  const [document, setDocument] = useState<CharacterDocument | null>(null);
  const [activeFile, setActiveFile] = useState('');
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
  }, [services]);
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
    setActiveFile(Object.keys(value.texts)[0] ?? '');
    setDirty(false);
    setPendingDelete(false);
  };
  return (
    <section className="settings-page character-library-page" aria-label="角色卡">
      <div className="settings-page-content character-library-content">
        <header className="settings-page-header character-library-heading">
          <div>
            <h1>角色卡</h1>
            <p>为新会话选择角色。每个会话始终使用绑定的角色和版本。</p>
          </div>
          <div className="character-library-actions">
            <Button
              disabled={busy || dirty}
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
              新建角色
            </Button>
            <Button
              disabled={busy || dirty}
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
              导入角色卡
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
              key={character.characterId}
              character={character}
              selected={document?.characterId === character.characterId}
              onClick={() => {
                if (busy || dirty) return;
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
                  disabled={busy || dirty}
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
                  disabled={busy || dirty}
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
                    disabled={busy || dirty}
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
                    disabled={busy || dirty}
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
            <div className="character-file-select">
              <span>文件</span>
              <Select
                aria-label="角色卡文件"
                className="character-file-trigger"
                value={activeFile || undefined}
                disabled={!activeFile}
                placeholder="无可编辑文件"
                onValueChange={setActiveFile}
                options={characterDeclaredFiles(document.manifest)
                  .filter((file) => file.path in document.texts)
                  .map((file) => ({
                    value: file.path,
                    label: `${file.path} · ${file.role === 'fixed' ? '固定提示词' : file.role === 'worldbook' ? '世界书' : file.role}`,
                  }))}
              />
            </div>
            {activeFile && (
              <Textarea
                aria-label="角色卡文件内容"
                className="character-document-editor"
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
            )}
            <p className="character-document-help">
              {document.builtin
                ? '内置角色可导出查看。'
                : '保存会创建新修订，已有会话保持原版本。世界书使用二级标题；支持 id、触发词、常驻、连带触发词和内容。'}
            </p>
            {!document.builtin && (
              <div className="character-library-actions">
                <Button
                  disabled={busy || !dirty || !document.name.trim()}
                  onClick={() =>
                    void run(async () => {
                      const value = await services.characterLibrary({
                        type: 'save',
                        characterId: document.characterId,
                        expectedRevision: document.revision,
                        name: document.name,
                        description: document.description,
                        texts: document.texts,
                      });
                      const file = activeFile;
                      openDocument(value);
                      setActiveFile(file);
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
                  disabled={busy || !dirty}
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
