import type { IsoDate, TaskNode } from './model.js';

/** True for a `YYYY-MM-DD` string that names a day that exists. */
export function isRealDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** A task's own sort date, ignoring its subtasks: due, else start. */
export function ownDate(node: TaskNode): IsoDate | undefined {
  return node.dates.due ?? node.dates.start;
}
