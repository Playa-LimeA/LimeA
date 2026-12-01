import type { ChatModelOption, ModelServiceChannel } from '../../../../shared/contracts/chat';

export interface ChannelEntry {
  channel: ModelServiceChannel;
  vendorId: string;
}

/** 按 providerId 建一次索引，列表和编辑器共用，避免每行重复查找。 */
export function indexChannels(
  vendors: { vendorId: string; channels: ModelServiceChannel[] }[],
): Map<string, ChannelEntry> {
  return new Map(
    vendors.flatMap((vendor) =>
      vendor.channels.map((channel) => [
        channel.providerId,
        { channel, vendorId: vendor.vendorId },
      ]),
    ),
  );
}

export function indexModels(
  channel: ModelServiceChannel | undefined,
): Map<string, ChatModelOption> {
  return new Map(channel?.models.map((model) => [model.offeringId, model]));
}
