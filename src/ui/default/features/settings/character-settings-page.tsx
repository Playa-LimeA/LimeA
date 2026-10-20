import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { FileText, ImagePlus, Upload } from 'lucide-react';
import type {
  CharacterApi,
  CharacterSettingsView,
  CharacterState,
} from '../../../../shared/contracts/characters';
import {
  CHARACTER_PROMPT_MAX_CHARS,
  CHARACTER_PROMPT_MAX_FILE_BYTES,
} from '../../../../shared/contracts/characters';
import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/textarea';
import { CharacterAvatar, characterAvatarUrl } from '../../components/character-avatar';
import './character-settings.css';

type PromptField = 'soul' | 'voiceExamples';
const promptLabels = {
  soul: 'character.soul',
  voiceExamples: 'character.voiceExamples',
} as const;
const promptHelp = {
  soul: 'character.soulHelp',
  voiceExamples: 'character.voiceExamplesHelp',
} as const;
const messages = {
  saved: 'character.saved',
  imported: 'character.imported',
  readFailed: 'character.readFailed',
  saveFailed: 'character.saveFailed',
  fileInvalid: 'character.fileInvalid',
  avatarTooLarge: 'character.avatarTooLarge',
  avatarInvalid: 'character.avatarInvalid',
} as const;

function PromptEditor({
  field,
  value,
  disabled,
  onChange,
  onImport,
}: {
  field: PromptField;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  onImport: (event: ChangeEvent<HTMLInputElement>, field: PromptField) => void;
}) {
  const { t } = useTranslation('shell');
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="character-prompt-field">
      <div className="character-prompt-heading">
        <label htmlFor={'character-' + field}>
          {t(promptLabels[field])}
          <span>{field === 'soul' ? 'soul.md' : 'voice-examples.md'}</span>
        </label>
        <Button
          disabled={disabled}
          onClick={() => input.current?.click()}
          size="sm"
          variant="outline"
        >
          <Upload aria-hidden="true" className="size-icon-sm" />
          {t('character.importFile')}
        </Button>
        <input
          ref={input}
          hidden
          type="file"
          accept=".md,.markdown,text/markdown,text/plain"
          aria-label={t('character.importPrompt', { name: t(promptLabels[field]) })}
          disabled={disabled}
          onChange={(event) => onImport(event, field)}
        />
      </div>
      <p id={'character-' + field + '-help'}>{t(promptHelp[field])}</p>
      <Textarea
        id={'character-' + field}
        aria-describedby={'character-' + field + '-help'}
        className="character-prompt-editor"
        disabled={disabled}
        maxLength={CHARACTER_PROMPT_MAX_CHARS}
        placeholder={t('character.optional')}
        spellCheck={false}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}

export function CharacterSettingsPage({
  services,
  onSavingChange,
  onStateChange,
}: {
  services: CharacterApi;
  onSavingChange: (pending: boolean) => void;
  onStateChange: (state: CharacterState) => void;
}) {
  const { t } = useTranslation('shell');
  const [view, setView] = useState<CharacterSettingsView | null>(null);
  const [draft, setDraft] = useState<CharacterState | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<'save' | 'import' | 'avatar' | null>(null);
  const [error, setError] = useState<
    '' | 'readFailed' | 'saveFailed' | 'fileInvalid' | 'avatarTooLarge' | 'avatarInvalid'
  >('');
  const [notice, setNotice] = useState<'' | 'saved' | 'imported'>('');
  const busy = useRef(false);
  const loadVersion = useRef({ value: 0 });

  const load = useCallback(async () => {
    const status = loadVersion.current;
    const version = ++status.value;
    setLoading(true);
    setError('');
    setNotice('');
    try {
      const result = await services.getCharacterSettings();
      if (version !== status.value) return;
      setView(result);
      setDraft(result.state);
      onStateChange(result.state);
    } catch {
      if (version === status.value) setError('readFailed');
    } finally {
      if (version === status.value) setLoading(false);
    }
  }, [services, onStateChange]);
  useEffect(() => {
    const status = loadVersion.current;
    void load();
    return () => {
      status.value++;
    };
  }, [load]);

  const dirty =
    draft && view
      ? draft.mode !== view.state.mode ||
        draft.soul !== view.state.soul ||
        draft.voiceExamples !== view.state.voiceExamples ||
        JSON.stringify(draft.avatar) !== JSON.stringify(view.state.avatar)
      : false;

  async function save() {
    if (!draft || busy.current || !dirty) return;
    busy.current = true;
    setPending('save');
    onSavingChange(true);
    setError('');
    setNotice('');
    try {
      const result = await services.saveCharacterSettings({
        expectedRevision: draft.revision,
        mode: draft.mode,
        soul: draft.soul,
        voiceExamples: draft.voiceExamples,
        avatar: draft.avatar,
      });
      setView(result);
      setDraft(result.state);
      onStateChange(result.state);
      setNotice('saved');
    } catch {
      setError('saveFailed');
    } finally {
      busy.current = false;
      setPending(null);
      onSavingChange(false);
    }
  }

  async function importFile(event: ChangeEvent<HTMLInputElement>, field: PromptField) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || busy.current) return;
    if (file.size > CHARACTER_PROMPT_MAX_FILE_BYTES) {
      setError('fileInvalid');
      return;
    }
    busy.current = true;
    setPending('import');
    onSavingChange(true);
    setError('');
    setNotice('');
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      if (text.length > CHARACTER_PROMPT_MAX_CHARS) throw new Error('character-prompt-too-long');
      setDraft((current) => (current ? { ...current, [field]: text } : current));
      setNotice('imported');
    } catch {
      setError('fileInvalid');
    } finally {
      busy.current = false;
      setPending(null);
      onSavingChange(false);
    }
  }

  async function chooseAvatar() {
    if (busy.current) return;
    busy.current = true;
    setPending('avatar');
    onSavingChange(true);
    setError('');
    setNotice('');
    try {
      const result = await services.chooseCharacterAvatar();
      if (result.status === 'selected') {
        setDraft((current) =>
          current ? { ...current, avatar: { kind: 'image', dataUrl: result.avatarUrl } } : current,
        );
      } else if (result.status !== 'canceled') {
        setError(result.status === 'too-large' ? 'avatarTooLarge' : 'avatarInvalid');
      }
    } catch {
      setError('avatarInvalid');
    } finally {
      busy.current = false;
      setPending(null);
      onSavingChange(false);
    }
  }

  const modes = [
    {
      value: 'none',
      title: t('character.neutral'),
      description: t('character.neutralDescription'),
    },
    {
      value: 'limia',
      title: t('character.limia'),
      description: t('character.limiaDescription'),
    },
    {
      value: 'custom',
      title: t('character.custom'),
      description: t('character.customDescription'),
    },
  ] as const;
  const savedName =
    modes.find((mode) => mode.value === view?.state.mode)?.title ?? t('character.neutral');

  return (
    <section
      className="settings-page character-settings-page"
      aria-labelledby="character-settings-title"
    >
      <div className="settings-page-content">
        <header className="settings-page-header">
          <h1 id="character-settings-title">{t('settings.roleManagement')}</h1>
          <p>{t('character.description')}</p>
        </header>
        {loading ? (
          <div className="character-settings-loading" role="status" aria-busy="true">
            <p>{t('character.loading')}</p>
            <div />
            <div />
          </div>
        ) : view && draft ? (
          <>
            <div className="character-current">{t('character.current', { name: savedName })}</div>
            <fieldset className="character-options" disabled={Boolean(pending)}>
              <legend className="sr-only">{t('character.choose')}</legend>
              {modes.map((mode) => (
                <label
                  className="character-option"
                  key={mode.value}
                  data-selected={draft.mode === mode.value}
                >
                  <CharacterAvatar
                    className="character-option-icon"
                    src={characterAvatarUrl({ ...draft, mode: mode.value })}
                  />
                  <span className="character-option-copy">
                    <span className="character-option-title">
                      {mode.title}
                      {mode.value === 'limia' && (
                        <span className="character-english-name">Limia</span>
                      )}
                    </span>
                    <span>{mode.description}</span>
                  </span>
                  <input
                    type="radio"
                    name="character-mode"
                    value={mode.value}
                    checked={draft.mode === mode.value}
                    onChange={() => {
                      setDraft({ ...draft, mode: mode.value });
                      setNotice('');
                      setError('');
                    }}
                  />
                </label>
              ))}
            </fieldset>
            {draft.mode === 'limia' && (
              <div className="character-builtin">
                <div className="character-preview-heading">
                  <h2>
                    <FileText aria-hidden="true" className="size-icon-md" />
                    {t('character.preview')}
                  </h2>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={Boolean(pending)}
                    onClick={() => {
                      setDraft({
                        ...draft,
                        mode: 'custom',
                        ...view.builtin,
                        avatar: { kind: 'builtin', id: 'limia' },
                      });
                      setNotice('');
                      setError('');
                    }}
                  >
                    {t('character.editCopy')}
                  </Button>
                </div>
                {(['soul', 'voiceExamples'] as const).map((field) => (
                  <details className="character-prompt-preview" key={field}>
                    <summary>{t(promptLabels[field])}</summary>
                    <pre>{view.builtin[field]}</pre>
                  </details>
                ))}
              </div>
            )}
            {draft.mode === 'custom' && (
              <div className="character-custom-prompts">
                <div className="character-avatar-editor">
                  <CharacterAvatar
                    className="character-avatar-preview"
                    src={characterAvatarUrl(draft)}
                  />
                  <div className="character-avatar-copy">
                    <h2>{t('character.avatar')}</h2>
                    <p>{t('character.avatarHelp')}</p>
                    <div className="character-avatar-actions">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={Boolean(pending)}
                        onClick={() => void chooseAvatar()}
                      >
                        <ImagePlus aria-hidden="true" className="size-icon-sm" />
                        {t(draft.avatar ? 'character.changeAvatar' : 'character.chooseAvatar')}
                      </Button>
                      {draft.avatar && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={Boolean(pending)}
                          onClick={() => {
                            setDraft({ ...draft, avatar: null });
                            setNotice('');
                            setError('');
                          }}
                        >
                          {t('character.removeAvatar')}
                        </Button>
                      )}
                    </div>
                  </div>
                </div>
                {(['soul', 'voiceExamples'] as const).map((field) => (
                  <PromptEditor
                    key={field}
                    field={field}
                    value={draft[field]}
                    disabled={Boolean(pending)}
                    onChange={(value) => {
                      setDraft((current) => (current ? { ...current, [field]: value } : current));
                      setNotice('');
                    }}
                    onImport={(event, key) => void importFile(event, key)}
                  />
                ))}
              </div>
            )}
            <div className="character-settings-actions">
              <span>{dirty ? t('character.unsaved') : t('character.nextRun')}</span>
              <Button
                variant="ghost"
                disabled={!dirty || Boolean(pending)}
                onClick={() => {
                  setDraft(view.state);
                  setNotice('');
                  setError('');
                }}
              >
                {t('character.discard')}
              </Button>
              <Button disabled={!dirty || Boolean(pending)} onClick={() => void save()}>
                {t(pending === 'save' ? 'character.saving' : 'character.save')}
              </Button>
            </div>
          </>
        ) : null}
        {notice && (
          <p className="settings-save-success character-feedback" role="status">
            {t(messages[notice])}
          </p>
        )}
        {error && (
          <div className="character-feedback model-form-error" role="alert">
            <span>{t(messages[error])}</span>
            {(error === 'readFailed' || error === 'saveFailed') && (
              <Button
                disabled={Boolean(pending)}
                onClick={() => void load()}
                size="sm"
                variant="ghost"
              >
                {t('character.reload')}
              </Button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
