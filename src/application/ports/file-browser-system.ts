import type {
  DirectorySnapshot,
  FileBrowserError,
  FileLocation,
  FileSearchResult,
  HighlightResult,
  PreviewResult,
} from '../../shared/contracts/files.ts';

/** 预览读取的续读位置；身份用于核对续读时文件未变。 */
export interface PreviewPosition {
  byteOffset: number;
  startLine: number;
  identity?: string;
}
export interface PreviewRead {
  result: PreviewResult;
  next?: PreviewPosition;
  identity: string;
}

/**
 * 图片预览只需的读取能力：解析工作区内的真实路径并读取预览。
 * 实现负责链接、越界与根目录变化的拒绝。
 */
export interface FilePreviews {
  /** 工作区内路径的真实位置；越界或经链接离开工作区时拒绝。 */
  resolvePath(root: string, path: string): Promise<string>;
  readPreview(
    root: string,
    requested: string,
    position: PreviewPosition,
    signal: AbortSignal,
    options?: {
      location?: FileLocation | undefined;
      expectedRootIdentity?: string;
      /** 按行定位时的排队方（视图标识）；同一方的定位依次进行，排队超时以受限方式读取。 */
      owner?: string;
    },
  ): Promise<PreviewRead>;
}

/** 目录监听租约；释放后不再收到该监听者的事件，最后一个租约释放时关闭底层监听。 */
export interface FileWatchLease {
  ready: Promise<boolean>;
  release(): Promise<void>;
}

/**
 * 文件浏览服务使用的系统能力：路径与读取、目录监听、高亮工作线程、文件名搜索与按行定位排队。
 * 视图、订阅、事件预算与游标由应用层服务管理，这里只提供无业务状态的系统操作。
 */
export interface FileBrowserSystem extends FilePreviews {
  failure(error: unknown): FileBrowserError;
  /** 工作区根目录的身份；根目录不再是规范路径时以 `workspace-changed` 拒绝。 */
  rootIdentity(root: string): Promise<string>;
  relativePath(root: string, path: string): string;
  /** 文件当前的身份，与预览读取返回的身份可比较。 */
  pathIdentity(path: string): Promise<string>;
  inspectExternalTarget(
    root: string,
    requested: string,
  ): Promise<{ path: string; kind: 'file' | 'directory'; identity: string }>;
  readDirectory(
    root: string,
    requested: string,
    signal: AbortSignal,
  ): Promise<
    Pick<DirectorySnapshot, 'relativePath' | 'kind' | 'entries'> &
      Partial<Pick<DirectorySnapshot, 'totalCount' | 'observedCount' | 'limitReason'>>
  >;
  acquireWatch(
    path: string,
    listener: { change: (event: string, path: string) => void; error: (error: unknown) => void },
  ): FileWatchLease;
  highlight(preview: PreviewResult, signal: AbortSignal): Promise<HighlightResult>;
  searchNames(
    key: string,
    root: string,
    query: string,
    scope: string | undefined,
    signal: AbortSignal,
    attached?: () => void,
  ): Promise<FileSearchResult>;
  invalidateSearch(key: string, removed?: string): void;
  /** 系统资源计数，供诊断与泄漏检查；键随实现提供的计数扩展。 */
  diagnostics(): {
    physicalWatchers: number;
    highlightWorkers: number;
    seekIndexFiles: number;
    seekIndexBytes: number;
    activeSeeks: number;
    queuedSeeks: number;
    rgChildren: number;
    scans: number;
    consumers: number;
    candidateBytes: number;
  };
  dispose(): Promise<void>;
}
