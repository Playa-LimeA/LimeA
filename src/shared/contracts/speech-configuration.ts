import type { PublicSpeechConfiguration, SpeechConfigValidation } from '@limea/plugin-api';
import { speechError } from './speech-error.ts';
import {
  speechOptions,
  type SpeechDescriptor,
  type StoredSpeechConfiguration,
} from './speech-channels.ts';

export const publicSpeechConfig = (c: StoredSpeechConfiguration): PublicSpeechConfiguration => ({
  configurationId: c.configurationId,
  revision: c.revision,
  schemaVersion: c.schemaVersion,
  options: structuredClone(c.options),
  credentials: Object.fromEntries(Object.entries(c.credentials).map(([k, v]) => [k, Boolean(v)])),
});
export function defaultsFor(d: SpeechDescriptor): StoredSpeechConfiguration {
  return {
    configurationId: d.id + '.default',
    providerId: d.id,
    revision: 0,
    schemaVersion: d.schemaVersion,
    credentials: {},
    options: Object.fromEntries(
      d.fields
        .filter((f) => f.type !== 'secret' && f.default !== undefined)
        .map((f) => [f.key, f.default!]),
    ),
  };
}
export function validateFields(
  d: SpeechDescriptor,
  c: PublicSpeechConfiguration,
): SpeechConfigValidation {
  const fields: Record<string, string> = {};
  if (
    !speechOptions.safeParse(c.options).success ||
    Object.keys(c.options).some((k) => !d.fields.some((f) => f.key === k && f.type !== 'secret')) ||
    Object.keys(c.credentials).some(
      (k) => !d.fields.some((f) => f.key === k && f.type === 'secret'),
    )
  )
    return { status: 'invalid' };
  for (const f of d.fields) {
    const value =
      f.type === 'secret'
        ? Object.hasOwn(c.credentials, f.key)
          ? c.credentials[f.key]
          : false
        : Object.hasOwn(c.options, f.key)
          ? c.options[f.key]
          : undefined;
    if (value === undefined || value === null || value === '' || (f.type === 'secret' && !value)) {
      if (f.required) fields[f.key] = 'required';
      continue;
    }
    if (f.type === 'number') {
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        (f.min !== undefined && value < f.min) ||
        (f.max !== undefined && value > f.max) ||
        (f.step !== undefined &&
          Math.abs((value - (f.min ?? 0)) / f.step - Math.round((value - (f.min ?? 0)) / f.step)) >
            1e-8)
      )
        fields[f.key] = 'range';
    } else if (f.type === 'toggle' || f.type === 'secret') {
      if (typeof value !== 'boolean') fields[f.key] = 'type';
    } else if (
      typeof value !== 'string' ||
      value.length > f.maxLength ||
      (f.type === 'select' && f.choices && !f.choices.some((o) => o.value === value))
    )
      fields[f.key] = 'value';
  }
  return Object.keys(fields).length
    ? {
        status: Object.values(fields).every((v) => v === 'required') ? 'unconfigured' : 'invalid',
        fields,
      }
    : { status: 'ready' };
}
export function synchronousSpeechValue<T>(value: T): T {
  if (value instanceof Promise) {
    void value.catch(() => {});
    throw speechError('speech-config-invalid');
  }
  return value;
}
export function checkedValidation(value: unknown): SpeechConfigValidation {
  synchronousSpeechValue(value);
  if (
    !value ||
    typeof value !== 'object' ||
    !('status' in value) ||
    !['ready', 'invalid', 'unconfigured'].includes(String(value.status))
  )
    throw speechError('speech-config-invalid');
  if (value.status === 'ready') return { status: 'ready' };
  const result: SpeechConfigValidation = {
    status: value.status === 'invalid' ? 'invalid' : 'unconfigured',
  };
  if ('fields' in value && value.fields && typeof value.fields === 'object')
    result.fields = Object.fromEntries(
      Object.entries(value.fields)
        .slice(0, 64)
        .filter(
          ([k, v]) =>
            /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(k) &&
            typeof v === 'string' &&
            /^[a-z-]{1,64}$/.test(v),
        ),
    );
  return result;
}
