import type { TFunction } from 'i18next';
import { processDensitySchema, type ProcessDensity } from '../../../shared/contracts/appearance';
import type { SelectOption } from '../components/ui/select';

const labels = {
  compact: 'settings.processDensityCompact',
  standard: 'settings.processDensityStandard',
  detailed: 'settings.processDensityDetailed',
} as const satisfies Record<ProcessDensity, string>;

export function getProcessDensityOptions(t: TFunction<'shell'>): SelectOption<ProcessDensity>[] {
  return processDensitySchema.options.map((value) => ({ value, label: t(labels[value]) }));
}
