import type { Valley } from './pack';
export interface JourneyRecord {
  version: number;
  map: string;
  names: string[];
  limit: number;
  initial: number;
  pace: number;
  auto: boolean;
  time: number;
  seed: number;
  commands: number[];
  table?: TableConfig;
}
export type SeatModel = import('../../../../../../shared/contracts/game-center').GameModelSelection;
export function strategyLabel(avatar: string): string;
export type SeatMode = 'local' | 'chat' | 'auto';
export const modeNames: Record<SeatMode, string>;
export function perRound(mode: SeatMode, talk: boolean): number;
export function requestLimit(modes: SeatMode[], talk: boolean, limit: number): number;
export interface TableConfig {
  modes: SeatMode[];
  models: (SeatModel | null)[];
  talk: boolean;
  offline: boolean;
  lines: { seat: number; round: number; text: string; system: boolean }[];
  calls: number[];
  turn: number;
  spent: number;
  pending: number;
}
export function createTable(
  models: (SeatModel | null)[],
  talk: boolean,
  modes?: SeatMode[],
): TableConfig;
export const roles: { avatar: string; key: string; name: string; number: number }[];
export const lengths: number[], credits: number[], speeds: number[];
export function drawSeats(name: string): string[];
export function newTrip(
  names: string[],
  limit: number,
  initial: number,
  pace: number,
  auto: boolean,
): JourneyRecord;
export function loadSlot(
  route: Valley['route'],
  slot: number,
):
  | { record: JourneyRecord; round: number; finished: boolean; turns: number }
  | { error: string }
  | null;
export function deleteSlot(slot: number): boolean;
