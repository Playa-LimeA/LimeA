import { useEffect, useState } from 'react';
import { Check, ChevronDown, ImageIcon } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import type {
  ImageGenerationApi,
  ImageConfig,
  ImageConfigWrite,
  ImageModelTestResult,
} from '../../../../shared/contracts/image-generation';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Switch } from '../../components/ui/switch';
import { Select } from '../../components/ui/select';

const modelPresets = ['gpt-image-1.5', 'gpt-image-2', 'gpt-image-1', 'gpt-image-1-mini'];

export function ImageGenerationSettings({ services }: { services: ImageGenerationApi }) {
  const { t } = useTranslation('shell');
  const [config, setConfig] = useState<ImageConfig | null>(null);
  const [failed, setFailed] = useState(false);
  const [revision, reload] = useState(0);
  useEffect(() => {
    let active = true;
    services.getImageGenerationSettings().then(
      (value) => {
        if (active) {
          setConfig(value);
          setFailed(false);
        }
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [services, revision]);
  return (
    <>
      <div className="settings-service-heading mt-(--ui-gap-section)">
        <h2 className="settings-preference-heading">
          <ImageIcon aria-hidden="true" />
          {t('imageGeneration.title')}
        </h2>
      </div>
      {failed ? (
        <p role="alert">
          {t('imageGeneration.loadError')}{' '}
          <Button onClick={() => reload((v) => v + 1)}>{t('imageGeneration.reload')}</Button>
        </p>
      ) : config ? (
        <ImageServiceForm
          key={config.revision}
          config={config}
          services={services}
          saved={setConfig}
          reload={() => reload((v) => v + 1)}
        />
      ) : null}
    </>
  );
}
function ImageServiceForm({
  config,
  services,
  saved,
  reload,
}: {
  config: ImageConfig;
  services: ImageGenerationApi;
  saved: (v: ImageConfig) => void;
  reload: () => void;
}) {
  const { t } = useTranslation('shell');
  const [expanded, setExpanded] = useState(config.enabled);
  const [endpoint, setEndpoint] = useState(config.endpoint);
  const [key, setKey] = useState('');
  const [model, setModel] = useState(config.model);
  const [references, setReferences] = useState(config.references);
  const [pending, setPending] = useState<'save' | 'test' | null>(null);
  const [testResult, setTestResult] = useState<ImageModelTestResult | 'failed' | null>(null);
  const dirty =
    endpoint.trim().replace(/\/+$/, '') !== config.endpoint ||
    model.trim() !== config.model ||
    key !== '' ||
    references !== config.references;
  const canTest = config.enabled && config.hasKey && !dirty;
  async function testModel() {
    if (pending || !canTest) return;
    setPending('test');
    setTestResult(null);
    try {
      setTestResult(await services.testImageGenerationModel(config.revision));
    } catch {
      setTestResult('failed');
    } finally {
      setPending(null);
    }
  }
  const [error, setError] = useState<'failed' | 'conflict' | null>(null);
  async function persist(enabled: boolean, edit: boolean) {
    if (pending) return;
    setPending('save');
    setTestResult(null);
    setError(null);
    try {
      saved(
        await services.saveImageGenerationSettings({
          enabled,
          expectedRevision: config.revision,
          endpoint: edit ? endpoint : config.endpoint,
          model: edit ? model : config.model,
          references: edit ? references : config.references,
          ...(edit && key ? { apiKey: key } : {}),
        }),
      );
    } catch (e) {
      setError(String(e).includes('image-config-changed') ? 'conflict' : 'failed');
    } finally {
      setPending(null);
    }
  }
  return (
    <div className="settings-preference-group settings-service-group">
      <div className="command-setting-row">
        <h3 id="image-generation-enabled">{t('imageGeneration.enable')}</h3>
        <Switch
          aria-labelledby="image-generation-enabled"
          checked={expanded}
          disabled={!!pending}
          onCheckedChange={(next) => {
            if (config.hasKey) void persist(next, false);
            else {
              setExpanded(next);
              if (!next) setKey('');
            }
          }}
        />
      </div>
      {expanded && (
        <form
          className="image-service-form"
          onChange={() => setTestResult(null)}
          onSubmit={(e) => {
            e.preventDefault();
            void persist(true, true);
          }}
        >
          <fieldset className="search-source-fields" disabled={!!pending}>
            <label htmlFor="generation-endpoint">{t('imageGeneration.endpoint')}</label>
            <Input
              id="generation-endpoint"
              type="url"
              required
              value={endpoint}
              onChange={(e) => setEndpoint(e.target.value)}
            />
            <label htmlFor="generation-key">{t('imageGeneration.key')}</label>
            <Input
              id="generation-key"
              type="password"
              autoComplete="new-password"
              required={!config.hasKey || endpoint.trim().replace(/\/+$/, '') !== config.endpoint}
              placeholder={config.hasKey ? t('imageGeneration.savedKey') : undefined}
              value={key}
              onChange={(e) => setKey(e.target.value)}
            />
            <label htmlFor="generation-model">{t('imageGeneration.model')}</label>
            <div className="flex items-center gap-1">
              <Input
                id="generation-model"
                required
                maxLength={160}
                autoComplete="off"
                spellCheck={false}
                placeholder={t('imageGeneration.enterModel')}
                value={model}
                onChange={(e) => setModel(e.target.value)}
              />
              <DropdownMenu.Root>
                <DropdownMenu.Trigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label={t('imageGeneration.chooseModel')}
                    title={t('imageGeneration.chooseModel')}
                  >
                    <ChevronDown aria-hidden="true" />
                  </Button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content
                    className="ui-select-content p-1"
                    align="end"
                    sideOffset={4}
                    collisionPadding={8}
                  >
                    <DropdownMenu.RadioGroup
                      value={model}
                      onValueChange={(value) => {
                        setTestResult(null);
                        setModel(value);
                      }}
                    >
                      {[...new Set([...modelPresets, config.model])].map((name) => (
                        <DropdownMenu.RadioItem className="ui-select-item" key={name} value={name}>
                          <span className="ui-select-item-label">{name}</span>
                          <DropdownMenu.ItemIndicator className="ui-select-item-indicator">
                            <Check aria-hidden="true" className="size-icon-sm" />
                          </DropdownMenu.ItemIndicator>
                        </DropdownMenu.RadioItem>
                      ))}
                    </DropdownMenu.RadioGroup>
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>
            </div>
            <details>
              <summary>{t('imageGeneration.advanced')}</summary>
              <div className="search-source-fields">
                <label id="generation-reference-mode">{t('imageGeneration.mode')}</label>
                <Select
                  aria-labelledby="generation-reference-mode"
                  value={references}
                  onValueChange={(v) => {
                    setTestResult(null);
                    setReferences(v as ImageConfigWrite['references']);
                  }}
                  options={(['auto', 'text', 'images'] as const).map((value) => ({
                    value,
                    label: t(`imageGeneration.${value}`),
                  }))}
                />
              </div>
            </details>
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" disabled={!!pending}>
                {t(config.enabled ? 'imageGeneration.update' : 'imageGeneration.save')}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={!!pending || !canTest}
                onClick={() => void testModel()}
              >
                {t('imageGeneration.testModel')}
              </Button>
            </div>
            <div
              role="status"
              aria-live="polite"
              className="text-muted-foreground text-sm empty:hidden"
            >
              {pending === 'test'
                ? t('imageGeneration.testing')
                : !canTest
                  ? t('imageGeneration.saveBeforeTest')
                  : testResult === 'failed'
                    ? t('imageGeneration.testFailed')
                    : testResult && (
                        <>
                          {t(`imageGeneration.modelTest.${testResult.outcome}`)}{' '}
                          {[
                            testResult.status && 'HTTP ' + testResult.status,
                            t('imageGeneration.elapsed', { ms: testResult.elapsedMs }),
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                          {testResult.outcome === 'settingsChanged' && (
                            <Button type="button" onClick={reload}>
                              {t('imageGeneration.reload')}
                            </Button>
                          )}
                        </>
                      )}
            </div>
          </fieldset>
        </form>
      )}
      {error && (
        <p role="alert" className="search-settings-feedback" data-error="true">
          {t(`imageGeneration.${error}`)}{' '}
          {error === 'conflict' && <Button onClick={reload}>{t('imageGeneration.reload')}</Button>}
        </p>
      )}
    </div>
  );
}
