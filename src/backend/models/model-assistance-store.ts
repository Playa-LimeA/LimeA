import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  DEFAULT_MODEL_ASSISTANCE_SETTINGS,
  modelAssistanceSettingsPatchSchema,
  modelAssistanceSettingsSchema,
  type ModelAssistanceSettings,
} from '../../shared/contracts/model-assistance.ts';

const savedModelAssistanceSettingsSchema = modelAssistanceSettingsSchema.extend({
  nextMessageSuggestions: modelAssistanceSettingsSchema.shape.nextMessageSuggestions.default(false),
});

export function createModelAssistanceStore(filePath: string) {
  let pending: Promise<void> = Promise.resolve();
  let closed = false;
  let controller = new AbortController();
  let snapshotProfile: string | undefined;
  const profileEdits = new Map<string, Set<string>>();

  async function read(): Promise<ModelAssistanceSettings> {
    let raw: string;
    try {
      raw = await readFile(filePath, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return { ...DEFAULT_MODEL_ASSISTANCE_SETTINGS };
      throw error;
    }
    return savedModelAssistanceSettingsSchema.parse(JSON.parse(raw));
  }

  async function write(settings: ModelAssistanceSettings): Promise<void> {
    const temporary = `${filePath}.${randomUUID()}.tmp`;
    try {
      await mkdir(dirname(filePath), { recursive: true });
      await writeFile(temporary, JSON.stringify(settings), { encoding: 'utf8', mode: 0o600 });
      await rename(temporary, filePath);
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }

  function serialize<T>(operation: () => Promise<T> | T): Promise<T> {
    if (closed) return Promise.reject(new Error('model-assistance-settings-closed'));
    const result = pending.then(operation);
    pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  function renewSnapshot() {
    const previous = controller;
    if (!closed) controller = new AbortController();
    snapshotProfile = undefined;
    previous.abort();
  }

  return {
    get: () => serialize(read),
    save(input: unknown) {
      return serialize(async () => {
        const patch = modelAssistanceSettingsPatchSchema.parse(input);
        const previous = await read();
        const settings = {
          enabled: patch.enabled ?? previous.enabled,
          selection: patch.selection === undefined ? previous.selection : patch.selection,
          autoTitle: patch.autoTitle ?? previous.autoTitle,
          nextMessageSuggestions: patch.nextMessageSuggestions ?? previous.nextMessageSuggestions,
        };
        if (
          settings.enabled !== previous.enabled ||
          settings.autoTitle !== previous.autoTitle ||
          settings.nextMessageSuggestions !== previous.nextMessageSuggestions ||
          settings.selection?.profileId !== previous.selection?.profileId ||
          settings.selection?.offeringId !== previous.selection?.offeringId
        ) {
          await write(settings);
          renewSnapshot();
        }
        return settings;
      });
    },
    snapshot() {
      return serialize(async () => {
        const settings = await read();
        const profileId = settings.selection?.profileId;
        if (profileId && profileEdits.has(profileId))
          return { settings, signal: AbortSignal.abort() };
        snapshotProfile = profileId;
        return { settings, signal: controller.signal };
      });
    },
    commitIfCurrent(signal: AbortSignal, commit: () => Promise<boolean>) {
      return serialize(() => (signal === controller.signal && !signal.aborted ? commit() : false));
    },
    beginSelectionEdit(profileId: string, editId: string) {
      return serialize(() => {
        const edits = profileEdits.get(profileId) ?? new Set<string>();
        edits.add(editId);
        profileEdits.set(profileId, edits);
        if (snapshotProfile === profileId) renewSnapshot();
      });
    },
    endSelectionEdit(profileId: string, editId: string) {
      return serialize(() => {
        const edits = profileEdits.get(profileId);
        if (!edits) return;
        edits.delete(editId);
        if (edits.size === 0) profileEdits.delete(profileId);
      });
    },
    dispose() {
      closed = true;
      renewSnapshot();
      return pending;
    },
  };
}
