/**
 * Urgency ordering (see "Ordering" in docs/format.md).
 *
 * Tasks sort by due date, else start date. A parent counts as its most urgent
 * open subtask. Undated tasks stick to the dated task above them, and unknown
 * lines hold their place in the list. Nothing here edits a task.
 */

import type { IsoDate, TaskNode, TimelineNode } from './model.js';
import { isTask } from './model.js';
import { ownDate } from './dates.js';

/** The earliest of a task's own sort date and those of its open subtasks. */
export function sortDate(node: TaskNode): IsoDate | undefined {
  let earliest = ownDate(node);
  for (const child of node.children) {
    if (!isTask(child) || child.checked) continue;
    const date = sortDate(child);
    if (date !== undefined && (earliest === undefined || date < earliest)) earliest = date;
  }
  return earliest;
}

/** Reorder the tasks in a list while every unknown line keeps its index. */
export function sortAroundUnknown(
  nodes: readonly TimelineNode[],
  sort: (tasks: TaskNode[]) => TaskNode[],
): TimelineNode[] {
  const sorted = sort(nodes.filter(isTask));
  let next = 0;
  return nodes.map((node) => (isTask(node) ? sorted[next++]! : node));
}

/** Order a list of siblings, and each task's subtasks, by urgency. */
export function orderByUrgency(nodes: readonly TimelineNode[]): TimelineNode[] {
  return sortAroundUnknown(nodes, (tasks) => {
    const lead: TaskNode[] = [];
    const groups: { date: IsoDate; milestone: boolean; tasks: TaskNode[] }[] = [];
    for (const task of tasks) {
      const date = sortDate(task);
      if (date !== undefined) groups.push({ date, milestone: task.isEvent, tasks: [task] });
      else (groups[groups.length - 1]?.tasks ?? lead).push(task);
    }
    // Array sort is stable, so equal dates keep their written order. On the same
    // day a milestone goes after the tasks that lead up to it.
    groups.sort((a, b) =>
      a.date === b.date ? Number(a.milestone) - Number(b.milestone) : a.date < b.date ? -1 : 1,
    );
    return [...lead, ...groups.flatMap((group) => group.tasks)].map((task) => ({
      ...task,
      children: orderByUrgency(task.children),
    }));
  });
}
