import { createHash, randomUUID } from 'node:crypto';
import type { PublicSpeechConfiguration, SpeechOperationContext } from '@limea/plugin-api';
import type {
  SpeechReferenceAudio,
  SpeechReferenceAudioReader,
  SpeechStore,
} from '../ports/speech-store.ts';
import type {
  createAbilityPluginHost,
  RegisteredSpeechProvider,
} from '../../plugins/backend/plugin-host.ts';
import { DEFAULT_SPEECH_CONFIG, type SpeechState } from '../../shared/contracts/speech.ts';
import {
  saveSpeechChannelSchema,
  speechPreferencesSchema,
  type SaveSpeechPreferencesInput,
  speechLibrarySchema,
  type SpeechLibrary,
  type SpeechChannelsView,
  type SaveSpeechChannelInput,
  type StoredSpeechConfiguration,
  speechProfileCommandSchema,
  type SpeechProfileCommand,
  type MimoReferenceSelection,
} from '../../shared/contracts/speech-channels.ts';
import { MIMO_PROVIDER_ID, MIMO_REFERENCE_FIELD } from '../../shared/contracts/mimo-speech.ts';
import { speechError } from '../../shared/contracts/speech-error.ts';
import {
  checkedValidation,
  defaultsFor,
  publicSpeechConfig,
  validateFields,
  speechServiceIdentity,
  synchronousSpeechValue,
} from './channel-config.ts';

export interface SpeechCredentialRequest {
  providerId: string;
  endpoint: string;
  ciphertext: string;
  configurationId?: string;
  slot?: string;
}
export function createSpeechChannels(options: {
  store: SpeechStore;
  host: ReturnType<typeof createAbilityPluginHost>;
  resolveCredential(
    ciphertext: string,
    binding?: Omit<SpeechCredentialRequest, 'ciphertext'>,
  ): Promise<string | null>;
  readFile(reference: string, providerId: string): Promise<{ bytes: Uint8Array; name: string }>;
  readMimoReference: SpeechReferenceAudioReader;
}) {
  let library: SpeechLibrary;
  let writes: Promise<unknown> = Promise.resolve();
  const failures = new Map<string, string>();
  let draftReference:
    { selection: MimoReferenceSelection; sample: SpeechReferenceAudio } | undefined;
  let readingReference: AbortController | undefined;
  const mutate = <T>(action: () => Promise<T>) => {
    const task = writes.then(action);
    writes = task.catch(() => {});
    return task;
  };
  const persist = async (next: SpeechLibrary, referenceAudio?: SpeechReferenceAudio) => {
    library = await options.store.saveSpeechLibrary({
      expectedRevision: library.revision,
      state: { ...next, revision: library.revision + 1 },
      ...(referenceAudio ? { referenceAudio } : {}),
    });
  };
  const configFor = (entry: RegisteredSpeechProvider) =>
    library.configurations[entry.provider.id] ?? defaultsFor(entry.descriptor);
  const validate = (
    entry: RegisteredSpeechProvider,
    config: PublicSpeechConfiguration,
    save = false,
  ) => {
    const common = validateFields(entry.descriptor, config);
    if (common.status === 'invalid') return common;
    const result = checkedValidation(
      save ? entry.provider.validateConfig(config) : entry.provider.checkConfig(config),
    );
    return common.status === 'unconfigured' && result.status === 'ready' ? common : result;
  };
  const reconcile = () =>
    mutate(async () => {
      for (const entry of options.host.speechProviders.values()) {
        const previous = library.configurations[entry.provider.id];
        if (!previous || previous.schemaVersion === entry.descriptor.schemaVersion) continue;
        try {
          if (
            previous.schemaVersion > entry.descriptor.schemaVersion ||
            !entry.provider.migrateConfig
          )
            throw speechError('speech-config-migration-failed');
          const changed = structuredClone(previous);
          while (changed.schemaVersion < entry.descriptor.schemaVersion) {
            changed.options = structuredClone(
              synchronousSpeechValue(
                entry.provider.migrateConfig(changed.options, changed.schemaVersion),
              ),
            );
            changed.schemaVersion++;
          }
          changed.revision++;
          if (validate(entry, publicSpeechConfig(changed), true).status === 'invalid')
            throw speechError('speech-config-migration-failed');
          await persist({
            ...library,
            configurations: { ...library.configurations, [entry.provider.id]: changed },
          });
          failures.delete(entry.provider.id);
        } catch {
          failures.set(entry.provider.id, 'speech-config-migration-failed');
        }
      }
    });
  const view = (): SpeechChannelsView => {
    const channels: SpeechChannelsView['channels'] = [];
    for (const entry of options.host.speechProviders.values()) {
      const configuration = publicSpeechConfig(configFor(entry));
      let state: ReturnType<typeof validate> = { status: 'invalid' };
      try {
        state = validate(entry, configuration);
      } catch {
        /* 不展示插件原始异常。 */
      }
      channels.push({
        descriptor: structuredClone(entry.descriptor),
        pluginId: entry.pluginId,
        version: entry.version,
        digest: entry.digest,
        configuration,
        status: failures.has(entry.provider.id) ? 'invalid' : state.status,
        ...('fields' in state && state.fields ? { fields: state.fields } : {}),
        ...(failures.has(entry.provider.id) ? { reason: failures.get(entry.provider.id)! } : {}),
        ...(entry.digest !== 'builtin' ? { resourceBase: `limea-plugin://${entry.digest}/` } : {}),
      });
    }
    for (const record of options.host.installations.values())
      if ('speech' in record.manifest)
        for (const descriptor of record.manifest.speech) {
          if (
            channels.some((c) => c.descriptor.id === descriptor.id) ||
            (!record.enabled &&
              descriptor.id !== library.selectedProviderId &&
              !Object.values(library.profiles).some(
                (profile) => profile.providerId === descriptor.id,
              ))
          )
            continue;
          channels.push({
            descriptor: structuredClone(descriptor),
            pluginId: record.manifest.id,
            version: record.manifest.version,
            digest: record.digest,
            status: record.enabled ? 'failed' : 'disabled',
            reason: record.enabled
              ? options.host.failures.get(record.manifest.id) === 'search-plugin-restart-required'
                ? 'speech-plugin-restart-required'
                : 'speech-plugin-load-failed'
              : 'speech-provider-unavailable',
            configuration: publicSpeechConfig(
              library.configurations[descriptor.id] ?? defaultsFor(descriptor),
            ),
          });
        }
    const order = [
      'limea.minimax',
      MIMO_PROVIDER_ID,
      ...[...options.host.installations.values()].flatMap((r) =>
        'speech' in r.manifest ? r.manifest.speech.map((d) => d.id) : [],
      ),
    ];
    channels.sort(
      (a, b) =>
        (order.indexOf(a.descriptor.id) < 0
          ? Number.MAX_SAFE_INTEGER
          : order.indexOf(a.descriptor.id)) -
        (order.indexOf(b.descriptor.id) < 0
          ? Number.MAX_SAFE_INTEGER
          : order.indexOf(b.descriptor.id)),
    );
    for (const providerId of new Set([
      library.selectedProviderId,
      ...Object.values(library.profiles).map((profile) => profile.providerId),
    ])) {
      if (channels.some((c) => c.descriptor.id === providerId)) continue;
      const saved = library.configurations[providerId];
      if (saved)
        channels.push({
          descriptor: {
            id: saved.providerId,
            name: saved.providerId,
            serviceType: 'cloud',
            serviceIdentity: 'unavailable',
            schemaVersion: saved.schemaVersion,
            fields: [],
            capabilities: {
              streaming: false,
              listVoices: false,
              listModels: false,
              uploadReference: false,
              cloneVoice: false,
            },
            scopeFields: [],
            actions: [],
          },
          pluginId: 'unavailable',
          version: '',
          digest: '',
          status: 'missing',
          reason: 'speech-provider-unavailable',
          configuration: publicSpeechConfig(saved),
        });
    }
    return {
      revision: library.revision,
      enabled: library.enabled,
      autoRead: library.autoRead,
      streaming: library.streaming,
      selectedProviderId: library.selectedProviderId,
      channels,
      profiles: Object.values(library.profiles).map((profile) => structuredClone(profile)),
      characterBindings: { ...library.characterBindings },
    };
  };
  const requireMimoReferenceSelection = (input: MimoReferenceSelection) => {
    if (!options.host.speechProviders.has(MIMO_PROVIDER_ID))
      throw speechError('speech-provider-unavailable');
    if (input.expectedRevision !== library.revision) throw speechError('speech-settings-conflict');
  };
  const prepareMimoAudio = (input: SaveSpeechChannelInput) => {
    if (input.providerId !== MIMO_PROVIDER_ID) return undefined;
    const reference = input.options[MIMO_REFERENCE_FIELD];
    if (!input.profile || typeof reference !== 'string')
      throw speechError('speech-reference-invalid');
    const { profileId } = input.profile;
    const previous = library.profiles[profileId];
    if (
      previous?.providerId === MIMO_PROVIDER_ID &&
      previous.options[MIMO_REFERENCE_FIELD] === reference
    )
      return undefined;
    if (
      draftReference?.sample.reference !== reference ||
      draftReference.selection.profileId !== profileId ||
      draftReference.selection.expectedRevision !== input.expectedRevision
    )
      throw speechError('speech-reference-invalid');
    return draftReference.sample;
  };
  const prepare = (input: SaveSpeechChannelInput, credentials?: Record<string, string | null>) => {
    if (input.expectedRevision !== library.revision) throw speechError('speech-settings-conflict');
    const entry = options.host.speechProviders.get(input.providerId);
    if (!entry) throw speechError('speech-provider-unavailable');
    const old = configFor(entry);
    if (old.schemaVersion !== entry.descriptor.schemaVersion)
      throw speechError('speech-config-migration-failed');
    const next: StoredSpeechConfiguration = {
      ...old,
      revision: old.revision + 1,
      options: structuredClone(input.options),
      credentials: {
        ...(speechServiceIdentity(entry.descriptor, old.options) ===
        speechServiceIdentity(entry.descriptor, input.options)
          ? old.credentials
          : {}),
        ...credentials,
      },
    };
    const referenceAudio = prepareMimoAudio(input);
    if (input.providerId === MIMO_PROVIDER_ID) delete next.options[MIMO_REFERENCE_FIELD];
    const publicConfig = publicSpeechConfig(next);
    for (const [name, value] of Object.entries(input.secrets))
      publicConfig.credentials = { ...publicConfig.credentials, [name]: Boolean(value) };
    const result = validate(entry, publicConfig, true);
    if (result.status === 'invalid') throw speechError('speech-config-invalid');
    return { entry, next, referenceAudio };
  };
  return {
    get state() {
      return library;
    },
    async initialize(old: SpeechState) {
      library = (await options.store.getSpeechLibrary()) ?? {
        revision: old.revision,
        enabled: old.config.enabled,
        autoRead: old.config.autoRead,
        streaming: old.config.streaming,
        selectedProviderId: 'limea.minimax',
        configurations: {
          'limea.minimax': {
            configurationId: 'limea.minimax.default',
            providerId: 'limea.minimax',
            revision: old.revision,
            schemaVersion: 1,
            options: Object.fromEntries(
              Object.entries(old.config).filter(
                ([k]) => !['enabled', 'autoRead', 'streaming'].includes(k),
              ),
            ),
            credentials: { apiKey: old.credential },
          },
        },
        profiles: {},
        characterBindings: {},
      };
      speechLibrarySchema.parse(library);
      await reconcile();
    },
    async view() {
      await reconcile();
      return view();
    },
    requireMimoReferenceSelection,
    async stageMimoReference(input: MimoReferenceSelection, path: string) {
      requireMimoReferenceSelection(input);
      readingReference?.abort(speechError('speech-cancelled'));
      const reading = new AbortController();
      readingReference = reading;
      try {
        const sample = await options.readMimoReference(path, reading.signal);
        reading.signal.throwIfAborted();
        requireMimoReferenceSelection(input);
        const reference = randomUUID();
        draftReference = {
          selection: input,
          sample: { ...sample, reference, profileId: input.profileId },
        };
        return reference;
      } finally {
        if (readingReference === reading) readingReference = undefined;
      }
    },
    clearMimoReference() {
      readingReference?.abort(speechError('speech-cancelled'));
      readingReference = undefined;
      draftReference = undefined;
    },
    prepare(raw: SaveSpeechChannelInput) {
      const input = saveSpeechChannelSchema.parse(raw);
      const { entry, next } = prepare(input);
      return {
        configurationId: next.configurationId,
        serviceIdentity: speechServiceIdentity(entry.descriptor, next.options),
        secretLimits: Object.fromEntries(
          entry.descriptor.fields
            .filter((f) => f.type === 'secret')
            .map((f) => [f.key, f.maxLength]),
        ),
      };
    },
    savePreferences(raw: SaveSpeechPreferencesInput) {
      return mutate(async () => {
        const input = speechPreferencesSchema.parse(raw);
        if (input.expectedRevision !== library.revision)
          throw speechError('speech-settings-conflict');
        const { expectedRevision: _revision, ...preferences } = input;
        const staged = draftReference;
        await persist({ ...library, ...preferences });
        if (
          staged &&
          draftReference === staged &&
          staged.selection.expectedRevision === input.expectedRevision
        )
          staged.selection = { ...staged.selection, expectedRevision: library.revision };
        return view();
      });
    },
    save(raw: SaveSpeechChannelInput, credentials: Record<string, string | null> = {}) {
      return mutate(async () => {
        const input = saveSpeechChannelSchema.parse(raw);
        if (Object.keys(credentials).some((k) => !Object.hasOwn(input.secrets, k)))
          throw speechError('speech-config-invalid');
        const { next, referenceAudio } = prepare(input, credentials);
        const profiles = { ...library.profiles };
        if (input.profile) {
          const previous = profiles[input.profile.profileId];
          profiles[input.profile.profileId] = {
            ...input.profile,
            providerId: input.providerId,
            revision: (previous?.revision ?? 0) + 1,
            schemaVersion: next.schemaVersion,
            options: structuredClone(input.options),
          };
        }
        await persist(
          {
            ...library,
            profiles,
            selectedProviderId: input.providerId,
            enabled: input.enabled,
            autoRead: input.autoRead,
            streaming: input.streaming,
            configurations: { ...library.configurations, [input.providerId]: next },
          },
          referenceAudio,
        );
        if (referenceAudio && draftReference?.sample === referenceAudio) draftReference = undefined;
        return view();
      });
    },
    profileCommand(raw: SpeechProfileCommand) {
      return mutate(async () => {
        const input = speechProfileCommandSchema.parse(raw);
        if (input.expectedRevision !== library.revision)
          throw speechError('speech-settings-conflict');
        if (input.type === 'delete') {
          if (!library.profiles[input.profileId]) throw speechError('speech-profile-unavailable');
          const profiles = { ...library.profiles };
          delete profiles[input.profileId];
          await persist({ ...library, profiles });
        } else {
          if (input.profileId && !library.profiles[input.profileId])
            throw speechError('speech-profile-unavailable');
          const characterBindings = { ...library.characterBindings };
          if (input.profileId) characterBindings[input.characterId] = input.profileId;
          else delete characterBindings[input.characterId];
          await persist({ ...library, characterBindings });
        }
        return view();
      });
    },
    async capture(profileId?: string) {
      await reconcile();
      const profile = profileId ? library.profiles[profileId] : undefined;
      if (profileId && !profile) throw speechError('speech-profile-unavailable');
      const entry = options.host.speechProviders.get(
        profile?.providerId ?? library.selectedProviderId,
      );
      if (!entry) throw speechError('speech-provider-unavailable');
      const configuration = structuredClone(configFor(entry));
      if (profile) {
        if (profile.schemaVersion !== entry.descriptor.schemaVersion)
          throw speechError('speech-config-migration-failed');
        configuration.options = structuredClone(profile.options);
        // Service credentials retain their original configuration binding.
      }
      if (configuration.schemaVersion !== entry.descriptor.schemaVersion)
        throw speechError('speech-config-migration-failed');
      return {
        entry,
        configuration,
        revision: library.revision,
        enabled: library.enabled,
        autoRead: library.autoRead,
        streaming: library.streaming,
        ...(profile ? { profileId: profile.profileId, profileRevision: profile.revision } : {}),
      };
    },
    requireReady(entry: RegisteredSpeechProvider, configuration: StoredSpeechConfiguration) {
      const result = validate(entry, publicSpeechConfig(configuration));
      if (result.status !== 'ready')
        throw speechError(
          result.status === 'unconfigured' ? 'speech-config-required' : 'speech-config-invalid',
        );
    },
    scope(entry: RegisteredSpeechProvider, c: StoredSpeechConfiguration) {
      // 旧 MiniMax 目录的密文摘要维持不变。
      if (entry.provider.id === 'limea.minimax' && !entry.descriptor.scopeFields.length)
        return createHash('sha256')
          .update(c.credentials['apiKey'] ?? '')
          .digest('hex');
      return createHash('sha256')
        .update(
          JSON.stringify({
            provider: entry.provider.id,
            service: entry.descriptor.serviceIdentity,
            credentials: Object.fromEntries(
              Object.entries(c.credentials).sort(([a], [b]) => a.localeCompare(b)),
            ),
            conditions: [...entry.descriptor.scopeFields].sort().map((k) => [k, c.options[k]]),
          }),
        )
        .digest('hex');
    },
    context(
      entry: RegisteredSpeechProvider,
      c: StoredSpeechConfiguration,
      signal: AbortSignal,
      profileId?: string,
    ): SpeechOperationContext {
      return {
        signal,
        reportProgress: () => {},
        configuration: publicSpeechConfig(c),
        credentials: {
          get: async (name) => {
            signal.throwIfAborted();
            if (!entry.descriptor.fields.some((f) => f.key === name && f.type === 'secret'))
              throw speechError('speech-action-invalid');
            const ciphertext = c.credentials[name];
            if (!ciphertext) return null;
            const value = await options.resolveCredential(ciphertext, {
              providerId: entry.provider.id,
              endpoint: speechServiceIdentity(entry.descriptor, c.options),
              configurationId: c.configurationId,
              slot: name,
            });
            signal.throwIfAborted();
            return value;
          },
        },
        files: {
          async read(reference) {
            if (entry.provider.id !== MIMO_PROVIDER_ID)
              return options.readFile(reference, entry.provider.id);
            signal.throwIfAborted();
            if (!profileId || c.options[MIMO_REFERENCE_FIELD] !== reference)
              throw speechError('speech-reference-invalid');
            const sample = await options.store.getSpeechReferenceAudio(reference, profileId);
            signal.throwIfAborted();
            if (!sample) throw speechError('speech-reference-invalid');
            return { bytes: sample.audio, name: `reference.${sample.format}` };
          },
        },
      };
    },
    legacy() {
      const c = library.configurations['limea.minimax'];
      return {
        ...DEFAULT_SPEECH_CONFIG,
        ...c?.options,
        enabled: library.enabled,
        autoRead: library.autoRead,
        streaming: library.streaming,
        revision: library.revision,
        credentialConfigured: Boolean(c?.credentials['apiKey']),
      };
    },
    settled: () => writes,
  };
}
