/** 存档、排期和交易都使用从 1 开始的累计天数。 */
export const monthDays = 30;
export const detailDays = 3 * monthDays;
export const graceDays = 2;
/** 仅供没有商业市场的早期原型使用。 */
export const lastDay = monthDays;

export function monthNumber(day: number) {
  return Math.ceil(day / monthDays);
}
export function monthEnd(day: number) {
  return monthNumber(day) * monthDays;
}
export function monthStart(day: number) {
  return monthEnd(day) - monthDays + 1;
}
export function isMonthEnd(day: number) {
  return day === monthEnd(day);
}
