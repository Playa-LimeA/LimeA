export type ModelProviderProtocol = 'chat-completions' | 'anthropic' | 'responses';

export interface ModelProviderDescriptor {
  /** 渠道 ID，须以 `${plugin.id}.` 开头且不超过 96 字符。 */
  id: string;
  /** 界面展示名称。 */
  name: string;
  /** 包内静态图标路径（PNG/JPEG/WebP/SVG），缺省复用插件图标。 */
  icon?: string;
  /** 为 true 时，启用插件后自动在模型档案列表呈现托管档案。 */
  managedProfile?: boolean;
}

export type PluginModelConnectionState =
  | {
      status: 'ready';
      /** 仅允许本机回环 HTTP 根路径（http://127.0.0.1:<port>/... 或 http://localhost:<port>/...）。 */
      baseURL: string;
      /** 网关标识密钥或本机凭据。 */
      apiKey: string;
      protocol: ModelProviderProtocol;
      supportedProtocols?: ModelProviderProtocol[];
      version?: string;
    }
  | { status: 'offline'; reason: string }
  | { status: 'error'; reason: string };

export interface PluginDynamicModel {
  /** 发送给网关的原始模型标识（例如 provider/model 或 group/xxx）。 */
  apiModelId: string;
  /** 界面展示名称。 */
  displayName: string;
  /** 上游厂商或分组标识，仅用于展示。 */
  ownedBy?: string;
  contextWindow?: number | null;
  maxOutputTokens?: number | null;
  imageInput?: boolean;
  reasoning?: {
    supported: boolean;
    efforts?: string[];
    canDisable?: boolean;
  };
}

export interface ModelProviderPluginHandler {
  id: string;
  /** 探测本机服务状态并返回连接参数；禁止在 reason 中包含凭据。 */
  resolveConnection(signal: AbortSignal): Promise<PluginModelConnectionState>;
  /** 拉取当前可用语言模型与路由组列表。 */
  listModels(signal: AbortSignal): Promise<PluginDynamicModel[]>;
}
