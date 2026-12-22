/**
 * Section model shared by the formatter and validator so their placement logic
 * can never disagree.
 *
 * Top-level events partition the timeline. With event dates E0 < E1 < ... the
 * sections are:
 *   S0  = before E0
 *   Sk  = between E(k-1) and E(k)
 *   Sn  = after E(n-1)
 *
 * Placement of a dated task uses the anchor date (start ?? due):
 *   sectionIndex = count(events whose date <= anchor)
 * This resolves the both-inclusive boundary tie deterministically: a task whose
 * anchor equals an event date lands in the section AFTER that event.
 *
 * The upper bound (due <= next event date) is a *validity* constraint, not a
 * placement input — a task whose span straddles the next event is placed by its
 * anchor and flagged by the validator.
 */

import type { TaskDates, TaskNode, TimelineNode } from './model.js';

export interface Sectioning {
  /** Top-level events, in the order they will be emitted (sorted by date). */
  events: TaskNode[];
  /** Sorted event dates, parallel to `events`. */
  eventDates: string[];
}

export function anchorDate(node: TaskNode): string | undefined {
  return node.dates.start ?? node.dates.due;
}

export function endDate(node: TaskNode): string | undefined {
  return node.dates.due ?? node.dates.start;
}

/** Stable sort of top-level events by date. */
export function collectEvents(roots: TimelineNode[]): TaskNode[] {
  const events = roots.filter((n): n is TaskNode => n.kind === 'task' && n.isEvent);
  return stableSort(events, (a, b) => cmpStr(a.dates.due ?? '', b.dates.due ?? ''));
}

/**
 * Section index for a dated task: number of events whose date <= the task's
 * anchor date. Callers pass the sorted event date list.
 */
export function sectionIndexByDate(anchor: string, eventDates: string[]): number {
  let count = 0;
  for (const d of eventDates) {
    if (d <= anchor) count++;
    else break; // eventDates is sorted ascending
  }
  return count;
}

/**
 * Section index for an undated or completed task, decided by original file
 * position: the number of events that appeared before it in the source order.
 */
export function sectionIndexByPosition(node: TimelineNode, roots: TimelineNode[]): number {
  let count = 0;
  for (const r of roots) {
    if (r === node) break;
    if (r.kind === 'task' && r.isEvent) count++;
  }
  return count;
}

export function stableSort<T>(arr: readonly T[], cmp: (a: T, b: T) => number): T[] {
  return arr
    .map((v, i) => [v, i] as const)
    .sort((a, b) => cmp(a[0], b[0]) || a[1] - b[1])
    .map(([v]) => v);
}

export function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Case-folded text compare with a codepoint tiebreak for a total order. */
export function cmpText(a: string, b: string): number {
  const la = a.toLowerCase();
  const lb = b.toLowerCase();
  return cmpStr(la, lb) || cmpStr(a, b);
}

/**
 * Sort the comparable items by key and keep each non-comparable item attached to
 * the comparable item above it (leading non-comparables stay at the top).
 *
 * Used for the timeline: dated tasks/events are the comparables (sorted by
 * date); an undated task rides along with the dated task it followed. Ties keep
 * authored order (the sort is stable).
 */
export function sortWithAttached<T>(
  items: readonly T[],
  isComparable: (x: T) => boolean,
  key: (x: T) => string,
): T[] {
  const lead: T[] = [];
  const groups: { anchor: T; followers: T[] }[] = [];
  for (const x of items) {
    if (isComparable(x)) {
      groups.push({ anchor: x, followers: [] });
    } else {
      const last = groups[groups.length - 1];
      if (last) last.followers.push(x);
      else lead.push(x);
    }
  }
  groups.sort((a, b) => cmpStr(key(a.anchor), key(b.anchor)));
  const out: T[] = [...lead];
  for (const g of groups) {
    out.push(g.anchor);
    out.push(...g.followers);
  }
  return out;
}

/** True when a task carries its own start or due date. */
export function hasOwnDates(node: TaskNode): boolean {
  return node.dates.start !== undefined || node.dates.due !== undefined;
}

/** Sort key for a task's anchor date (`start ?? due`), empty when undated. */
export function anchorKey(node: TaskNode): string {
  return anchorDate(node) ?? '';
}

/** Number of events strictly before `date`. */
function eventsBeforeDate(date: string, eventDates: string[]): number {
  let count = 0;
  for (const d of eventDates) {
    if (d < date) count++;
    else break;
  }
  return count;
}

/**
 * Legal partition range implied by a task's own dates, clamped toward the
 * position it already occupies (minimal movement):
 *   start → cannot sit before the last event at or before it;
 *   due   → cannot sit after the first event after it.
 */
export function clampPartition(
  current: number,
  task: TaskNode,
  eventDates: string[],
  n: number,
  dates: TaskDates = task.dates,
): number {
  const lower = dates.start ? sectionIndexByDate(dates.start, eventDates) : 0;
  const upper = dates.due ? eventsBeforeDate(dates.due, eventDates) : n;
  const lo = Math.min(lower, upper);
  const hi = Math.max(lower, upper);
  return Math.min(Math.max(current, lo), hi);
}

export interface PartitionAssignment {
  events: TaskNode[];
  eventDates: string[];
  /** task -> partition index */
  part: Map<TaskNode, number>;
}

/**
 * Assign every task to a partition. Shared by the formatter (placement) and the
 * validator (parent/child agreement), so the two can never disagree.
 */
export function assignPartitions(
  roots: TimelineNode[],
  datesOf: (node: TaskNode) => TaskDates = (node) => node.dates,
): PartitionAssignment {
  const events = collectEvents(roots);
  const eventDates = events.map((e) => e.dates.due ?? '');
  const n = eventDates.length;
  const part = new Map<TaskNode, number>();

  function hasDates(node: TaskNode): boolean {
    const d = datesOf(node);
    return d.start !== undefined || d.due !== undefined;
  }

  function force(node: TaskNode, p: number): void {
    part.set(node, p);
    for (const child of node.children) force(child, p);
  }

  function assignUndated(node: TaskNode, p: number): number {
    part.set(node, p);
    let anchor = p;
    for (const child of sortWithAttached(node.children, hasOwnDates, anchorKey)) {
      anchor = hasDates(child) ? assign(child, p) : assignUndated(child, anchor);
    }
    return p;
  }

  function assign(node: TaskNode, current: number): number {
    if (hasDates(node)) {
      const p = clampPartition(current, node, eventDates, n, datesOf(node));
      part.set(node, p);
      for (const child of node.children) force(child, p);
      return p;
    }
    let anchor = current;
    const childParts: number[] = [];
    for (const child of sortWithAttached(node.children, hasOwnDates, anchorKey)) {
      if (hasDates(child)) {
        anchor = assign(child, current);
        childParts.push(anchor);
      } else {
        anchor = assignUndated(child, anchor);
        childParts.push(anchor);
      }
    }
    const p =
      childParts.length > 0 && childParts.every((x) => x === childParts[0])
        ? childParts[0]!
        : current;
    part.set(node, p);
    return p;
  }

  for (const node of roots) {
    if (node.kind !== 'task' || node.isEvent) continue;
    assign(node, sectionIndexByPosition(node, roots));
  }

  return { events, eventDates, part };
}
