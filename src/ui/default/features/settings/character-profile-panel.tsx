import { ImagePlus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { CharacterDocument } from '../../../../shared/contracts/character-library';
import { CHARACTER_IMAGE_REFERENCE_LIMIT } from '../../../../shared/contracts/character-library';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { CharacterSpeechBinding } from './character-speech-binding';

/** 角色卡「资料」标签：名称与简介随修订保存；参考图和朗读音色立即生效。 */
export function CharacterProfilePanel({
  document,
  busy,
  locked,
  onFieldChange,
  onAddReference,
  onRemoveReference,
}: {
  document: CharacterDocument;
  busy: boolean;
  /** 有未保存草稿或正在编辑条目时，立即生效的图片操作需要先保存，避免修订冲突。 */
  locked: boolean;
  onFieldChange: (field: 'name' | 'description', value: string) => void;
  onAddReference: () => void;
  onRemoveReference: (path: string) => void;
}) {
  const { t } = useTranslation('shell');
  const references = document.referenceImages;
  const full = references.length >= CHARACTER_IMAGE_REFERENCE_LIMIT;
  return (
    <div className="character-profile">
      {!document.builtin && (
        <section className="character-profile-section" aria-label="基本信息">
          <div className="character-document-fields">
            <label>
              名称
              <Input
                value={document.name}
                maxLength={80}
                disabled={busy}
                onChange={(event) => onFieldChange('name', event.target.value)}
              />
            </label>
            <label>
              简介
              <Input
                value={document.description}
                maxLength={2000}
                disabled={busy}
                placeholder="一句话介绍这个角色"
                onChange={(event) => onFieldChange('description', event.target.value)}
              />
            </label>
          </div>
        </section>
      )}
      {!document.builtin && (
        <section
          className="character-profile-section character-reference-images"
          aria-labelledby="character-reference-images-heading"
        >
          <div className="character-profile-section-heading">
            <h3 id="character-reference-images-heading">
              {t('settings.characterReferenceImages')}
            </h3>
            <span className="character-profile-count">
              {references.length} / {CHARACTER_IMAGE_REFERENCE_LIMIT}
            </span>
          </div>
          <p>
            {t('settings.characterReferenceImagesDescription', {
              count: CHARACTER_IMAGE_REFERENCE_LIMIT,
            })}
          </p>
          <ul>
            {references.map(({ path, name, preview }) => (
              <li key={path} className="character-reference-image">
                <img src={preview} alt="" />
                <span title={name}>{name}</span>
                <Button
                  size="icon-xs"
                  variant="secondary"
                  className="character-reference-remove"
                  disabled={busy || locked}
                  aria-label={t('settings.characterRemoveReferenceImageNamed', { name })}
                  title={t('settings.characterRemoveReferenceImage')}
                  onClick={() => onRemoveReference(path)}
                >
                  <X aria-hidden="true" />
                </Button>
              </li>
            ))}
            {!full && (
              <li>
                <button
                  type="button"
                  className="character-reference-add"
                  disabled={busy || locked}
                  onClick={onAddReference}
                >
                  <ImagePlus aria-hidden="true" />
                  <span>{t('settings.characterAddReferenceImages')}</span>
                </button>
              </li>
            )}
          </ul>
          {locked && <p className="character-profile-hint">保存或放弃当前修改后可调整参考图。</p>}
        </section>
      )}
      <CharacterSpeechBinding key={document.characterId} characterId={document.characterId} />
      {document.builtin && (
        <p className="character-document-help">
          内置角色不能修改设定，可以导出查看或复制为新角色。
        </p>
      )}
    </div>
  );
}
