import {
  inputContextOffset,
  type MessageInputContext,
} from '../../../../shared/contracts/message-input-context.ts';
import { composerDraftBlocks } from './composer-annotation.ts';
import type { ComposerSelection } from './composer-selection.ts';

export interface ComposerHistoryValue {
  command?:
    | import('../../../../shared/contracts/conversation-commands.ts').ConversationCommandId
    | undefined;
  value: string;
  inputContext?: MessageInputContext | undefined;
}

export interface ComposerCheckpoint extends ComposerHistoryValue {
  selection: ComposerSelection;
}

export const COMPOSER_UNDO_LIMIT = 50;
export const COMPOSER_HISTORY_BYTES = 8 * 1024 * 1024;

const context = (value: ComposerHistoryValue) =>
  value.inputContext
    ? { ...value.inputContext, textOffset: inputContextOffset(value.value, value.inputContext) }
    : null;

export function sameComposerValue(left: ComposerHistoryValue, right: ComposerHistoryValue) {
  return (
    left.value === right.value &&
    left.command === right.command &&
    JSON.stringify(context(left)) === JSON.stringify(context(right))
  );
}

const size = (checkpoint: ComposerCheckpoint) =>
  2 * (checkpoint.value.length + JSON.stringify(context(checkpoint)).length) + 32;

/** 只保存当前草稿的原文、任务信息与选区，不保存展示 DOM 或跨会话状态。 */
export class ComposerHistory {
  private checkpoints: ComposerCheckpoint[];
  private index = 0;
  private active: boolean;
  private group: string | undefined;
  private preparedGroup: string | undefined;
  private merge = false;

  constructor(initial: ComposerCheckpoint) {
    this.checkpoints = [initial];
    this.active = Boolean(initial.command) || composerDraftBlocks(initial.value).length > 0;
  }

  get current() {
    return this.checkpoints[this.index]!;
  }
  get enabled() {
    return this.active;
  }

  reset(next: ComposerCheckpoint) {
    this.checkpoints = [next];
    this.index = 0;
    this.active = Boolean(next.command) || composerDraftBlocks(next.value).length > 0;
    this.group = this.preparedGroup = undefined;
    this.merge = false;
  }

  prepare(before: ComposerCheckpoint, group?: string) {
    if (!sameComposerValue(before, this.current)) this.record(before);
    this.merge =
      group !== undefined &&
      group === this.group &&
      before.selection.start === this.current.selection.start &&
      before.selection.end === this.current.selection.end;
    this.preparedGroup = group;
    this.checkpoints[this.index] = before;
  }

  record(next: ComposerCheckpoint, { trackPlainText = false } = {}) {
    if (sameComposerValue(next, this.current)) return;
    if (
      !this.active &&
      !trackPlainText &&
      !next.command &&
      !composerDraftBlocks(next.value).length
    ) {
      this.reset(next);
      return;
    }
    this.active = true;
    this.checkpoints = this.checkpoints.slice(0, this.index + 1);
    if (this.merge && this.index > 0) this.checkpoints[this.index] = next;
    else {
      this.checkpoints.push(next);
      this.index++;
    }
    this.group = this.preparedGroup;
    this.preparedGroup = undefined;
    this.merge = false;
    let bytes = this.checkpoints.reduce((total, checkpoint) => total + size(checkpoint), 0);
    while (
      this.index > 0 &&
      (this.checkpoints.length > COMPOSER_UNDO_LIMIT + 1 || bytes > COMPOSER_HISTORY_BYTES)
    ) {
      bytes -= size(this.checkpoints.shift()!);
      this.index--;
    }
  }

  move(direction: -1 | 1): ComposerCheckpoint | undefined {
    const index = this.index + direction;
    this.group = this.preparedGroup = undefined;
    this.merge = false;
    if (index < 0 || index >= this.checkpoints.length) return undefined;
    this.index = index;
    return this.current;
  }
}
