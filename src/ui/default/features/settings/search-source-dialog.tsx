import { useState } from 'react';
import { Eye, EyeOff, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { JsonValue } from '../../../../shared/contracts/json';
import type {
  SearchSettingsApi,
  SearchSettingsView,
} from '../../../../shared/contracts/web-search';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';

export function SearchSourceDialog({
  provider,
  services,
  onSaved,
  onClose,
  onReturnFocus,
}: {
  provider: SearchSettingsView['providers'][number];
  services: SearchSettingsApi;
  onSaved: (settings: SearchSettingsView) => void;
  onClose: () => void;
  onReturnFocus: () => void;
}) {
  const { t } = useTranslation('shell');
  const [key, setKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [endpoint, setEndpoint] = useState(provider.config.endpoint);
  const [options, setOptions] = useState(JSON.stringify(provider.config.options, null, 2));
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const builtin = provider.id.startsWith('limea.');
  const changed =
    Boolean(key.trim()) ||
    endpoint !== provider.config.endpoint ||
    options !== JSON.stringify(provider.config.options, null, 2);

  async function save(clearKey = false) {
    setPending(true);
    setMessage('');
    setFailed(false);
    try {
      const parsed: unknown = JSON.parse(options);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        throw new Error('Invalid options');
      const result = await services.saveSearchSource({
        providerId: provider.id,
        endpoint,
        options: parsed as Record<string, JsonValue>,
        ...(key.trim() && !clearKey ? { apiKey: key.trim() } : {}),
        ...(clearKey ? { clearKey: true } : {}),
      });
      setKey('');
      onSaved(result);
      onClose();
    } catch {
      setFailed(true);
      setMessage(t('webSearch.saveFailed'));
    } finally {
      setPending(false);
    }
  }
  async function test() {
    setPending(true);
    setMessage('');
    setFailed(false);
    try {
      const result = await services.testSearchProvider(provider.id);
      setMessage(t('webSearch.testPassed', { count: result.sourceCount }));
    } catch {
      setFailed(true);
      setMessage(t('webSearch.testFailed'));
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogContent
        className="settings-model-dialog search-source-dialog"
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onReturnFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{provider.name}</DialogTitle>
          <DialogDescription>{t('webSearch.configureDescription')}</DialogDescription>
        </DialogHeader>
        <DialogClose asChild>
          <Button
            aria-label={t('settings.closeDialog')}
            className="settings-model-dialog-close"
            disabled={pending}
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <X aria-hidden="true" className="size-icon-md" />
          </Button>
        </DialogClose>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <fieldset className="search-source-fields" disabled={pending}>
            {!builtin && (
              <>
                <label htmlFor="search-endpoint">{t('webSearch.endpoint')}</label>
                <Input
                  id="search-endpoint"
                  type="url"
                  required
                  value={endpoint}
                  onChange={(event) => setEndpoint(event.target.value)}
                  autoComplete="off"
                />
              </>
            )}
            <label htmlFor="search-key">{t('webSearch.apiKey')}</label>
            <div className="settings-key-input">
              <Input
                id="search-key"
                type={showKey ? 'text' : 'password'}
                value={key}
                required={!provider.config.credentialConfigured}
                onChange={(event) => setKey(event.target.value)}
                autoComplete="new-password"
                spellCheck={false}
                placeholder={t(
                  provider.config.credentialConfigured
                    ? 'webSearch.keySaved'
                    : 'webSearch.keyPlaceholder',
                )}
              />
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t(showKey ? 'settings.hideKey' : 'settings.showKey')}
                aria-pressed={showKey}
                onClick={() => setShowKey(!showKey)}
              >
                {showKey ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
              </Button>
            </div>
            <p className="search-setting-note">{t('webSearch.keyDescription')}</p>
            {!builtin && (
              <>
                <label htmlFor="search-options">{t('webSearch.options')}</label>
                <textarea
                  id="search-options"
                  value={options}
                  onChange={(event) => setOptions(event.target.value)}
                  spellCheck={false}
                  rows={5}
                />
                <p className="search-setting-note">{t('webSearch.optionsDescription')}</p>
              </>
            )}
            <div className="search-source-test">
              <Button
                type="button"
                variant="outline"
                onClick={() => void test()}
                disabled={provider.status !== 'ready' || changed}
              >
                {t('webSearch.test')}
              </Button>
              <p className="search-setting-note">{t('webSearch.testDescription')}</p>
            </div>
          </fieldset>
          {message && (
            <p
              className="search-settings-feedback"
              role={failed ? 'alert' : 'status'}
              data-error={failed}
            >
              {message}
            </p>
          )}
          <DialogFooter className="settings-model-dialog-footer search-source-footer">
            {provider.config.credentialConfigured && (
              <Button
                className="search-source-clear"
                type="button"
                variant="ghost"
                disabled={pending}
                onClick={() => void save(true)}
              >
                {t('webSearch.clearKey')}
              </Button>
            )}
            <Button type="button" variant="outline" disabled={pending} onClick={onClose}>
              {t('chat.cancel')}
            </Button>
            <Button
              type="submit"
              disabled={pending || (!key.trim() && !provider.config.credentialConfigured)}
            >
              {t('webSearch.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
