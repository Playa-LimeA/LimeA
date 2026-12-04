export function exactQueryParams(
  searchParams: URLSearchParams,
  expected: Record<string, string | number | boolean | undefined>,
): boolean {
  const expectedEntries = Object.entries(expected).filter(
    (entry): entry is [string, string | number | boolean] => entry[1] !== undefined,
  );
  const actualPairs = [...searchParams];
  if (actualPairs.length !== expectedEntries.length) return false;
  const actualMap = new Map<string, string>();
  for (const [key, value] of actualPairs) {
    if (actualMap.has(key)) return false;
    actualMap.set(key, value);
  }
  return expectedEntries.every(([key, value]) => actualMap.get(key) === String(value));
}
