// Adapted from DeepSeek Harness d7432673, packages/llm/llm/src/content.ts
// Copyright (c) 2026 DeepSeek. MIT License. See LICENSES/DeepSeek-Harness-LICENSE.txt.

export function offloadedImagePrefixCount(
  lengths: readonly number[],
  budget: {
    maxImages?: number | undefined;
    maxBytes?: number | undefined;
    countQuantum?: number | undefined;
    byteQuantum?: number | undefined;
  },
): number {
  const total = lengths.reduce((sum, bytes) => sum + bytes, 0);
  const excessCount =
    budget.maxImages === undefined ? 0 : Math.max(0, lengths.length - budget.maxImages);
  const excessBytes = budget.maxBytes === undefined ? 0 : Math.max(0, total - budget.maxBytes);
  if (excessCount === 0 && excessBytes === 0) return 0;
  const countQuantum = budget.countQuantum ?? 1;
  const byteQuantum = budget.byteQuantum ?? 1;
  const removeCount = excessCount === 0 ? 0 : Math.ceil(excessCount / countQuantum) * countQuantum;
  const removeBytes = excessBytes === 0 ? 0 : Math.ceil(excessBytes / byteQuantum) * byteQuantum;
  let count = 0;
  let removedBytes = 0;
  for (const imageBytes of lengths) {
    const byteTargetMet =
      removeBytes === 0 ||
      (byteQuantum === 1 ? removedBytes >= removeBytes : removedBytes > removeBytes);
    if (count >= removeCount && byteTargetMet) break;
    removedBytes += imageBytes;
    count += 1;
  }
  return count;
}
