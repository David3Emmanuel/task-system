/**
 * Recurrence rules for tasks, written Obsidian-style in the task text:
 *
 *   - [ ] Mow lawn 🔁 every week 📅 2026-09-01
 *   - [ ] Standup notes 🔁 daily
 *   - [ ] Backup 🔁 every 2 weeks
 *
 * A rule is anchored to the task's dates (no wall-clock): when a recurring task
 * is completed, its next occurrence is derived by advancing the current due/start
 * date by the rule's interval. `parseRecurrence` reads the rule from the task
 * text; `nextDate` advances an ISO date by that rule deterministically.
 *
 * The whole rule must match one of these forms (case-insensitive). Anything else
 * is unreadable, never read as the nearest rule that is:
 *   daily | every day                  -> +1 day
 *   every <n> days                     -> +n days
 *   weekly | every week                -> +7 days
 *   biweekly | every <n> weeks         -> +7*n days
 *   monthly | every month              -> +1 calendar month
 *   every <n> months                   -> +n calendar months
 *   yearly | every year                -> +1 year
 *   every <n> years                    -> +n years
 */

import type { TaskNode, TimelineNode } from './model.js';
import { isTask } from './model.js';
import { ownDate } from './dates.js';

export type RecurUnit = 'day' | 'week' | 'month' | 'year';

export interface Recurrence {
  count: number;
  unit: RecurUnit;
}

const MARK = '🔁';

const WORDS: Record<string, Recurrence | undefined> = {
  daily: { count: 1, unit: 'day' },
  weekly: { count: 1, unit: 'week' },
  biweekly: { count: 2, unit: 'week' },
  monthly: { count: 1, unit: 'month' },
  yearly: { count: 1, unit: 'year' },
};

/** True when the text carries a `🔁`, readable or not. */
export function hasRecurrence(text: string): boolean {
  return text.includes(MARK);
}

/** Parse the `🔁 <rule>` in a task's text, or null if there is none it can read. */
export function parseRecurrence(text: string): Recurrence | null {
  const i = text.indexOf(MARK);
  if (i === -1) return null;
  // A rule runs until a character that cannot be part of one, such as a tag or
  // another emoji field. This is how the Obsidian Tasks plugin delimits it.
  const rule = /^[a-z0-9, !]*/i
    .exec(text.slice(i + MARK.length).trimStart())![0]
    .trim()
    .toLowerCase();

  const word = WORDS[rule];
  if (word) return word;
  const m = /^every (?:(day|week|month|year)|([1-9]\d{0,3}) (day|week|month|year)s?)$/.exec(rule);
  if (!m) return null;
  return { count: Number(m[2] ?? 1), unit: (m[1] ?? m[3]) as RecurUnit };
}

/** What closing a task as done means for its series. */
export type RepeatPlan =
  { kind: 'none' | 'exists' | 'unreadable' | 'ended' } | { kind: 'create'; rule: Recurrence };

/**
 * Decide the next repeat of `node` from what is already beside it. Other tools
 * may have created it, so a sibling with the same text and a later date counts
 * even if it has been closed too. Undated repeats only count while open.
 */
export function planRepeat(node: TaskNode, siblings: readonly TimelineNode[]): RepeatPlan {
  if (!hasRecurrence(node.text)) return { kind: 'none' };
  const date = ownDate(node);
  const exists = siblings.some((other) => {
    if (!isTask(other) || other === node || other.text !== node.text) return false;
    const otherDate = ownDate(other);
    if (date === undefined) return otherDate === undefined && !other.checked;
    return otherDate !== undefined && otherDate > date;
  });
  if (exists) return { kind: 'exists' };
  const rule = parseRecurrence(node.text);
  if (!rule) return { kind: 'unreadable' };
  if (node.checked && !node.cancelled && node.dates.done) return { kind: 'ended' };
  return { kind: 'create', rule };
}

/** Advance an ISO `YYYY-MM-DD` date by a recurrence interval. */
export function nextDate(iso: string, rule: Recurrence): string {
  const [y, mo, d] = iso.split('-').map(Number);
  if (!y || !mo || !d) return iso;
  if (rule.unit === 'day') return addDays(y, mo, d, rule.count);
  if (rule.unit === 'week') return addDays(y, mo, d, rule.count * 7);
  if (rule.unit === 'month') return addMonths(y, mo, d, rule.count);
  return addMonths(y, mo, d, rule.count * 12); // year
}

function addDays(y: number, mo: number, d: number, n: number): string {
  const ms = Date.UTC(y, mo - 1, d) + n * 86_400_000;
  const dt = new Date(ms);
  return fmt(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
}

function addMonths(y: number, mo: number, d: number, n: number): string {
  const total = mo - 1 + n;
  const ny = y + Math.floor(total / 12);
  const nm = ((total % 12) + 12) % 12;
  const nd = Math.min(d, daysInMonth(ny, nm + 1));
  return fmt(ny, nm + 1, nd);
}

function daysInMonth(y: number, mo: number): number {
  return new Date(Date.UTC(y, mo, 0)).getUTCDate();
}

function fmt(y: number, mo: number, d: number): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${y}-${p(mo)}-${p(d)}`;
}
