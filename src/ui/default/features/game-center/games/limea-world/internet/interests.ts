// Only anonymous counts for predefined topics and virtual hosts. No query, post or author history.
type Counter = { day: number; weight: number };
export type Interests = ReadonlyMap<string, Counter>;
const limit = 48;
const key = (match: string) => 'limea.world.search.v1.' + match;

export function loadInterests(match: string): Interests {
  try {
    const data = JSON.parse(localStorage.getItem(key(match)) ?? '[]');
    if (Array.isArray(data)) {
      return new Map(
        data
          .slice(0, limit)
          .filter(
            (pair) =>
              Array.isArray(pair) &&
              typeof pair[0] === 'string' &&
              Number.isInteger(pair[1]?.day) &&
              Number.isFinite(pair[1]?.weight) &&
              pair[1].weight > 0 &&
              pair[1].weight <= 4,
          ),
      );
    }
  } catch {
    /* Storage can be disabled. */
  }
  return new Map();
}

export function saveInterests(match: string, interests: Interests) {
  try {
    if (interests.size) localStorage.setItem(key(match), JSON.stringify([...interests]));
    else localStorage.removeItem(key(match));
  } catch {
    /* Keep the session usable in memory. */
  }
}

function value(interests: Interests, key: string, day: number) {
  const entry = interests.get(key);
  return entry ? entry.weight * Math.pow(0.5, Math.max(0, day - entry.day) / 5) : 0;
}

export function record(interests: Interests, keys: string[], day: number): Interests {
  const next = new Map(interests);
  for (const key of keys) {
    next.delete(key);
    next.set(key, { day, weight: Math.min(4, value(interests, key, day) + 1) });
  }
  while (next.size > limit) next.delete(next.keys().next().value!);
  return next;
}

export function affinity(interests: Interests, [source, topic]: string[], day: number) {
  // Prefer a deliberate visit over other sites that merely share a topic.
  const direct = source ? value(interests, source, day) : 0;
  const related = topic ? value(interests, topic, day) : 0;
  return (0.65 * direct + 0.35 * related) / 4;
}
