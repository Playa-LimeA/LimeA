import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useId, useState } from 'react';
import { Brain, Image, Search, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { ChatModelOption, ModelProfileModel } from '../../../../shared/contracts/chat';
import { formatContextTokens } from '../../../../shared/models/model-metadata';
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
import { Switch } from '../../components/ui/switch';
import { ModelIcon } from '../../components/model-icon';

export function ModelPickerDialog({
  models,
  selectedModels,
  disabled,
  onApply,
  onClose,
  onReturnFocus,
}: {
  models: ChatModelOption[];
  selectedModels: ModelProfileModel[];
  disabled: boolean;
  onApply: (models: ModelProfileModel[]) => void;
  onClose: () => void;
  onReturnFocus: () => void;
}) {
  const { t } = useTranslation('shell');
  const id = useId();
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState(
    () => new Set(selectedModels.map((model) => model.offeringId)),
  );
  const query = search.trim().toLowerCase();
  const availableModels = models.filter((model) =>
    (model.modelName + ' ' + model.apiModelId).toLowerCase().includes(query),
  );
  const toggleModel = (offeringId: string, checked: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) next.add(offeringId);
      else next.delete(offeringId);
      return next;
    });
  };
  const apply = () => {
    if (disabled || !selected.size) return;
    const original = new Map(selectedModels.map((model) => [model.offeringId, model]));
    onApply(
      [...selected].map((offeringId) => original.get(offeringId) ?? { offeringId, settings: {} }),
    );
    onClose();
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="settings-model-dialog settings-model-picker-dialog"
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onReturnFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('settings.addModels')}</DialogTitle>
          <DialogDescription>{t('settings.selectModelsDescription')}</DialogDescription>
        </DialogHeader>
        <DialogClose asChild>
          <Button
            aria-label={t('settings.closeDialog')}
            className="settings-model-dialog-close"
            size="icon-sm"
            type="button"
            variant="ghost"
          >
            <X aria-hidden="true" className="size-icon-md" />
          </Button>
        </DialogClose>
        <div className="settings-model-search">
          <ScrapbookIcon name="search-content" fallback={Search} className="size-icon-sm" />
          <Input
            aria-label={t('settings.searchModels')}
            disabled={disabled}
            onChange={(event) => setSearch(event.currentTarget.value)}
            placeholder={t('settings.searchModels')}
            value={search}
          />
        </div>
        <div
          className="settings-catalog-model-options"
          role="group"
          aria-label={t('settings.profileModels')}
        >
          {availableModels.length === 0 ? (
            <p role="status">{t('settings.noModelsFound')}</p>
          ) : (
            availableModels.map((model) => {
              const controlId = `${id}-${model.offeringId}`;
              const checked = selected.has(model.offeringId);
              return (
                <label
                  className="settings-catalog-model-option"
                  data-selected={checked}
                  data-disabled={disabled}
                  htmlFor={controlId}
                  key={model.offeringId}
                >
                  <ModelIcon model={model} size="var(--ui-icon-lg)" />
                  <span className="settings-catalog-model-copy">
                    <span id={`${controlId}-name`} title={model.modelName}>
                      {model.modelName}
                    </span>
                    <small id={`${controlId}-api`} title={model.apiModelId}>
                      {model.apiModelId}
                    </small>
                  </span>
                  <span className="settings-catalog-model-tags">
                    {model.inputModalities.includes('image') && (
                      <span title={t('settings.modality_image')}>
                        <Image aria-hidden="true" className="size-icon-sm" />
                      </span>
                    )}
                    {model.reasoningSupport === 'supported' && (
                      <span title={t('settings.reasoningTag')}>
                        <ScrapbookIcon
                          name="reasoning-still"
                          fallback={Brain}
                          aria-hidden="true"
                          className="size-icon-sm"
                        />
                      </span>
                    )}
                    {model.contextWindow != null && (
                      <span title={t('settings.contextWindow')}>
                        {formatContextTokens(model.contextWindow)}
                      </span>
                    )}
                  </span>
                  <Switch
                    aria-labelledby={`${controlId}-name`}
                    aria-describedby={`${controlId}-api`}
                    checked={checked}
                    data-offering-id={model.offeringId}
                    disabled={disabled}
                    id={controlId}
                    onCheckedChange={(next) => toggleModel(model.offeringId, next)}
                  />
                </label>
              );
            })
          )}
        </div>
        <DialogFooter className="settings-model-dialog-footer">
          <span className="settings-model-picker-count" aria-live="polite">
            {selected.size
              ? t('settings.selectedModelCount', { count: selected.size })
              : t('settings.modelsRequired')}
          </span>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t('settings.cancelParameters')}
            </Button>
          </DialogClose>
          <Button disabled={disabled || !selected.size} onClick={apply} type="button">
            {t('settings.done')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
