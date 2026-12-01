import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { lstat, open, unlink } from 'node:fs/promises';
import electronUpdater, { type ResolvedUpdateFileInfo, type UpdateInfo } from 'electron-updater';
import type { ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider';
import {
  fetchUpdateManifest,
  type UpdateManifest,
  type UpdateSource,
  type UpdateTrust,
} from './update-manifest.ts';

const { CancellationToken, NsisUpdater, Provider } = electronUpdater;

export type VerifiedUpdate = UpdateManifest;

export interface UpdateDownloadProgress {
  transferred: number;
  total: number;
  percent: number;
}

export interface WindowsUpdaterPort {
  check(source: UpdateSource, signal: AbortSignal): Promise<VerifiedUpdate | null>;
  download(
    update: VerifiedUpdate,
    signal: AbortSignal,
    onProgress: (progress: UpdateDownloadProgress) => void,
  ): Promise<string>;
  verifyInstaller(path: string, update: VerifiedUpdate): Promise<void>;
  install(): boolean;
}

export class InstallerIntegrityError extends Error {
  readonly code = 'invalid-installer';

  constructor(cause?: unknown) {
    super('安装包校验失败', { cause });
    this.name = 'InstallerIntegrityError';
  }
}

function toUpdateInfo(manifest: UpdateManifest): UpdateInfo {
  const file = Object.freeze({
    url: manifest.artifactUrl,
    size: manifest.size,
    sha512: manifest.sha512,
  });
  const files = [file];
  Object.freeze(files);
  return Object.freeze({
    version: manifest.version,
    releaseDate: manifest.releaseDate,
    releaseNotes: manifest.notes,
    files,
    // Required by the v26 interface even though the complete installer is selected from files.
    path: file.url,
    sha512: file.sha512,
  });
}

export async function verifyWindowsInstaller(path: string, update: VerifiedUpdate): Promise<void> {
  let corruptFile: BigIntStats | undefined;
  try {
    const file = await open(path, 'r');
    try {
      const stats = await file.stat({ bigint: true });
      if (!stats.isFile()) throw new Error('安装包不是普通文件');
      if (stats.size !== BigInt(update.size)) {
        corruptFile = stats;
        throw new Error('安装包大小不匹配');
      }
      const hash = createHash('sha512');
      let size = 0;
      for await (const chunk of file.createReadStream({ autoClose: false })) {
        size += chunk.length;
        if (size > update.size) break;
        hash.update(chunk);
      }
      if (size !== update.size || hash.digest('base64') !== update.sha512) {
        corruptFile = stats;
        throw new Error('安装包摘要不匹配');
      }
    } finally {
      await file.close();
    }
  } catch (error) {
    if (corruptFile) {
      try {
        const entry = await lstat(path, { bigint: true });
        if (entry.isFile() && entry.dev === corruptFile.dev && entry.ino === corruptFile.ino) {
          await unlink(path);
        }
      } catch (discardError) {
        if ((discardError as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw new InstallerIntegrityError(new AggregateError([error, discardError]));
        }
      }
    }
    throw new InstallerIntegrityError(error);
  }
}

export function createWindowsUpdater(
  trust: UpdateTrust,
  onError: (error: Error) => void = () => {},
): WindowsUpdaterPort {
  const updater = new NsisUpdater();
  updater.autoDownload = false;
  updater.autoInstallOnAppQuit = false;
  updater.allowDowngrade = false;
  updater.allowPrerelease = false;
  updater.disableDifferentialDownload = true;
  updater.disableWebInstaller = true;
  updater.on('error', onError);

  let candidate: VerifiedUpdate | undefined;
  let downloaded: { update: VerifiedUpdate; path: string; verified: boolean } | undefined;

  return {
    async check(source, signal) {
      candidate = undefined;
      downloaded = undefined;
      signal.throwIfAborted();
      let manifest: UpdateManifest | undefined;
      let checkedInfo: UpdateInfo | undefined;
      class SignedProvider extends Provider<UpdateInfo> {
        constructor(_options: unknown, _updater: unknown, runtime: ProviderRuntimeOptions) {
          super(runtime);
        }

        async getLatestVersion(): Promise<UpdateInfo> {
          manifest = await fetchUpdateManifest(trust, source, signal);
          checkedInfo = toUpdateInfo(manifest);
          return checkedInfo;
        }

        resolveFiles(info: UpdateInfo): ResolvedUpdateFileInfo[] {
          if (info !== checkedInfo) throw new Error('安装包与已验证清单不匹配');
          return info.files.map((file) => ({ url: new URL(file.url), info: file }));
        }
      }

      updater.setFeedURL({ provider: 'custom', updateProvider: SignedProvider });
      const result = await updater.checkForUpdates();
      signal.throwIfAborted();
      if (!result?.isUpdateAvailable) return null;
      if (!manifest || result.updateInfo !== checkedInfo)
        throw new Error('更新版本与已验证清单不匹配');
      candidate = manifest;
      return candidate;
    },

    async download(update, signal, onProgress) {
      signal.throwIfAborted();
      if (candidate !== update) throw new Error('更新候选已失效');
      downloaded = undefined;
      const cancellation = new CancellationToken();
      const cancel = () => cancellation.cancel();
      signal.addEventListener('abort', cancel, { once: true });
      updater.on('download-progress', onProgress);
      try {
        const files = await updater.downloadUpdate(cancellation);
        signal.throwIfAborted();
        const [path] = files;
        if (files.length !== 1 || !path || candidate !== update)
          throw new Error('已下载的安装包与候选不匹配');
        downloaded = { update, path, verified: false };
        return path;
      } finally {
        updater.removeListener('download-progress', onProgress);
        signal.removeEventListener('abort', cancel);
        cancellation.dispose();
      }
    },

    async verifyInstaller(path, update) {
      const current = downloaded;
      if (!current || current.update !== update || current.path !== path)
        throw new InstallerIntegrityError();
      current.verified = false;
      await verifyWindowsInstaller(path, update);
      if (downloaded !== current) throw new InstallerIntegrityError();
      current.verified = true;
    },

    install() {
      if (!downloaded?.verified) return false;
      downloaded = undefined;
      return updater.install(false, true);
    },
  };
}
