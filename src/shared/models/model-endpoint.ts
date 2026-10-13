import type {
  ModelApiProtocol,
  ModelServiceChannel,
  ModelServiceProfile,
} from '../contracts/chat.ts';

/** 只取档案地址或同协议的目录预设，不跨协议推断端点。 */
export function getModelEndpoint(
  configuration: { protocol: ModelApiProtocol; baseURL?: string | null },
  channel: ModelServiceChannel | undefined,
): string | undefined {
  const custom = typeof configuration.baseURL === 'string' ? configuration.baseURL.trim() : '';
  return custom || channel?.protocolBaseURLs[configuration.protocol]?.trim();
}

/** 界面和主进程共用选择边界；可发起请求不表示已经验证远程连接。 */
export function canCallModelProfile(
  profile: ModelServiceProfile,
  channel: ModelServiceChannel | undefined,
  offeringId: string = profile.defaultOfferingId,
): boolean {
  return Boolean(
    channel?.providerId === profile.providerId &&
    channel.runnableProtocols.includes(profile.protocol) &&
    getModelEndpoint(profile, channel) &&
    profile.models.some((model) => model.offeringId === offeringId) &&
    channel.models.some((model) => model.offeringId === offeringId),
  );
}
