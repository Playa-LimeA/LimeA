/** 内部流式显示顺序排程开关；不暴露为用户设置，仅用于回退或对照测试。 */
export const ENABLE_STREAMING_TIMELINE_SCHEDULER = true;

interface StreamingTimelineGlobal {
  __LIMEA_STREAMING_TIMELINE__?: boolean;
}

export function isStreamingTimelineEnabled(): boolean {
  const override = (globalThis as StreamingTimelineGlobal).__LIMEA_STREAMING_TIMELINE__;
  if (typeof override === 'boolean') return override;
  return ENABLE_STREAMING_TIMELINE_SCHEDULER;
}
