import { createMatch, drawSeats, roles } from './card-match.js';
export { drawSeats, roles };
export { strategyLabel } from './card-match.js';
export const lengths = [10, 20, 30];
export const credits = [1800, 2400, 3600];
export const speeds = [1, 3, 12];
export const modeNames = { local: '本地电脑', chat: 'AI 陪玩', auto: 'AI 自主对战' };
export const perRound = (mode, talk) => (mode === 'auto' ? 3 : mode === 'chat' && talk ? 1 : 0);
export function requestLimit(modes, talk, limit) {
  return modes.reduce((sum, mode) => sum + perRound(mode, talk) * limit, 0);
}
// V14 recorded a model only if it controlled the seat.
const legacyModes = (models) => models.map((m) => (m ? 'auto' : 'local'));
export function createTable(models, talk, modes = legacyModes(models)) {
  return {
    models,
    modes,
    talk,
    offline: false,
    lines: [],
    calls: [0, 0, 0],
    turn: -1,
    spent: 0,
    pending: -1,
  };
}
function checkedTable(raw, limit, count) {
  const int = (n, min, max) => Number.isInteger(n) && n >= min && n <= max;
  const id = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
  const { models, talk, offline, lines, calls, turn, spent, pending } = raw;
  if (
    !Array.isArray(models) ||
    models.length !== 3 ||
    !models.every((m) => m === null || (m && id(m.profileId, 128) && id(m.offeringId, 256))) ||
    typeof talk !== 'boolean' ||
    typeof offline !== 'boolean' ||
    !Array.isArray(lines) ||
    lines.length > 48 ||
    !lines.every(
      (l) =>
        int(l.seat, 0, 3) &&
        int(l.round, 1, limit) &&
        id(l.text, 80) &&
        typeof l.system === 'boolean',
    ) ||
    !Array.isArray(calls) ||
    calls.length !== 3 ||
    !calls.every((n) => int(n, 0, limit * 3)) ||
    !int(turn, -1, limit * 4 - 1) ||
    !int(spent, 0, 3) ||
    (pending !== -1 && pending !== count)
  )
    throw Error('Invalid table');
  const modes = raw.modes === undefined ? legacyModes(models) : raw.modes;
  if (
    !Array.isArray(modes) ||
    modes.length !== 3 ||
    !modes.every(
      (mode, i) =>
        typeof mode === 'string' &&
        Object.hasOwn(modeNames, mode) &&
        (mode === 'local') === (models[i] === null) &&
        calls[i] <= perRound(mode, talk) * limit,
    )
  )
    throw Error('Invalid seat modes');
  return {
    modes: [...modes],
    models: models.map((m) => m && { profileId: m.profileId, offeringId: m.offeringId }),
    talk,
    offline,
    lines: lines.map(({ seat, text, round, system }) => ({ seat, text, round, system })),
    calls: [...calls],
    turn,
    spent,
    pending,
  };
}

const maxCommands = 4096;
const prefix = 'limea.compute-journey.valley.';
const map = 'silicon-valley';
export function newTrip(names, limit, initial, pace, auto) {
  return {
    version: 1,
    map,
    names,
    limit,
    initial,
    pace,
    auto,
    seed: Math.floor(Math.random() * 4294967296),
    commands: [],
    time: Date.now(),
  };
}

// Rebuild live generators and cross-seat references from the rule RNG and accepted decisions.
// Decisions made by the computer are recorded too. Its policy never consumes the rule RNG.
export function openTrip(route, input) {
  const { version, map: region, seed, names, initial, limit, pace, auto, commands, time } = input;
  if (
    version !== 1 ||
    region !== map ||
    !Number.isInteger(seed) ||
    seed < 0 ||
    seed > 0xffffffff ||
    !Array.isArray(names) ||
    !credits.includes(initial) ||
    !lengths.includes(limit) ||
    !speeds.includes(pace) ||
    typeof auto !== 'boolean' ||
    !Number.isSafeInteger(time) ||
    time <= 0 ||
    time > 8640000000000000 ||
    !Array.isArray(commands) ||
    commands.length > maxCommands
  )
    throw Error('Invalid journey');
  let cursor = seed;
  const random = () => (cursor = (Math.imul(cursor, 1664525) + 1013904223) >>> 0) / 4294967296;
  const game = createMatch(route, names, random, { limit, initial });
  const record = { version, map, seed, names, initial, limit, pace, auto, commands: [], time };
  if (input.table !== undefined) record.table = checkedTable(input.table, limit, commands.length);
  let driving = false;
  // Negative codes start a seat. Remaining commands are index selections or acknowledgements.
  function apply(code) {
    if (!Number.isInteger(code) || game.result || record.commands.length >= maxCommands)
      throw Error('Invalid action');
    const request = game.pending;
    if (!request) {
      if (![-1, -2, -3].includes(code) || (game.index !== 0 && code !== -3))
        throw Error('Invalid driver');
      driving = code === -3;
      game.start(code !== -1);
    } else {
      if (request.options ? !request.options[code] || request.options[code].disabled : code !== 0)
        throw Error('Invalid choice');
      game.answer(request, code);
    }
    record.commands.push(code);
    return game.pending;
  }
  for (const code of commands) apply(code);
  return {
    game,
    record,
    get driving() {
      return driving;
    },
    start(cpu, choose) {
      return apply(cpu ? -3 : choose ? -2 : -1);
    },
    answer(index = 0) {
      return apply(index);
    },
    save(slot = 0) {
      try {
        record.time = Date.now();
        globalThis.localStorage.setItem(prefix + slot, JSON.stringify(record));
        return true;
      } catch {
        return false;
      }
    },
  };
}

export function loadSlot(route, slot) {
  let raw;
  try {
    raw = globalThis.localStorage.getItem(prefix + slot);
  } catch {
    return { error: '无法访问本机存储' };
  }
  if (raw === null) return null;
  try {
    if (raw.length > 65536) throw Error('Too large');
    const { game, record } = openTrip(route, JSON.parse(raw));
    return { record, round: game.round, finished: !!game.result, turns: game.history.length };
  } catch {
    return { error: '存档损坏或版本不兼容' };
  }
}
export function deleteSlot(slot) {
  try {
    globalThis.localStorage.removeItem(prefix + slot);
    return true;
  } catch {
    return false;
  }
}
