import assert from 'node:assert/strict';
import test from 'node:test';
import { computeScheduleRuleNextRunAt } from '../../../../shared/automations/automation-schedule.ts';
import {
  builderScheduleFingerprint,
  builderScheduleRule,
  canVisualizeCronInAutomationEditor,
  parseCronToBuilder,
} from './automation-format.ts';

/** 月度 weekday 的 builder 状态（对应「每月第一个周一 09:00」）。 */
function monthlyWeekdayBuilder() {
  const base = parseCronToBuilder('0 9 * * *');
  return {
    ...base,
    frequency: 'custom' as const,
    customUnit: 'monthly' as const,
    customInterval: 1,
    customMonthlyMode: 'weekday' as const,
    customWeekdays: [1],
    hour: 9,
    minute: 0,
  };
}

test('调度格式化：builder 直构月度 weekday 规则不丢语义', () => {
  const anchor = Date.parse('2026-03-15T10:00:00');
  const rule = builderScheduleRule(monthlyWeekdayBuilder(), anchor);
  assert.equal(rule.unit, 'monthly');
  assert.equal(rule.monthlyMode, 'weekday');
  assert.deepEqual(rule.weekdays, [1]);
  assert.equal(rule.monthDays, undefined);
  // 下一次必须是「四月的第一个周一 09:00」，而不是 anchor 日期。
  const next = computeScheduleRuleNextRunAt(rule, anchor + 60_000)!;
  const nextDate = new Date(next);
  assert.equal(nextDate.getDay(), 1);
  assert.ok(nextDate.getDate() <= 7, '应是当月第一个周一');
  assert.equal(nextDate.getMonth(), 3);
  assert.equal(nextDate.getHours(), 9);
});

test('调度格式化：# 与 L 语法及未知表达式不可可视化', () => {
  assert.equal(canVisualizeCronInAutomationEditor('0 9 * * 1#1'), false);
  assert.equal(canVisualizeCronInAutomationEditor('0 9 * * 5L'), false);
  assert.equal(canVisualizeCronInAutomationEditor('0 9 1 1 1'), false);
  assert.equal(canVisualizeCronInAutomationEditor('0 9 * * *'), true);
  assert.equal(canVisualizeCronInAutomationEditor('*/20 * * * *'), true);
  assert.equal(canVisualizeCronInAutomationEditor('0 9 * * 1-5'), true);
});

test('调度格式化：指纹只看调度定义，值变化才不同', () => {
  const builder = monthlyWeekdayBuilder();
  assert.equal(builderScheduleFingerprint(builder), builderScheduleFingerprint({ ...builder }));
  const changed = { ...builder, customInterval: 2 };
  assert.notEqual(builderScheduleFingerprint(builder), builderScheduleFingerprint(changed));
  const changedTime = { ...builder, hour: 10 };
  assert.notEqual(builderScheduleFingerprint(builder), builderScheduleFingerprint(changedTime));
});
