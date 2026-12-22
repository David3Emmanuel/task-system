/**
 * Validation: reports constraint violations without mutating the document.
 * Events do not partition or place anything, so there are no section checks.
 *
 * Severities:
 *  - error: violates a hard invariant.
 *  - warning: preserved but suspicious (orphan comment, unsupported line).
 *  - info: allowed but noteworthy (a closed task still in the timeline, or a
 *    parent date its open subtasks imply).
 */

import type { TaskDocument, TaskNode } from './model.js';
import { assignPartitions, clampPartition, hasOwnDates } from './sections.js';
import { suggestParentDates } from './infer.js';

export type Severity = 'error' | 'warning' | 'info';

export interface Issue {
  code: string;
  severity: Severity;
  message: string;
  /** 0-based source line when known. */
  line?: number;
}

export function validate(doc: TaskDocument): Issue[] {
  const issues: Issue[] = [];
  const { eventDates, part } = assignPartitions(doc.timeline);
  const n = eventDates.length;

  // Events need a date to sort among tasks.
  for (const node of doc.timeline) {
    if (node.kind === 'task' && node.isEvent && !node.dates.due) {
      issues.push({
        code: 'EVENT_NO_DATE',
        severity: 'error',
        message: `Event "${node.text}" has no date. Add a 📅 date so it can be placed.`,
        line: node.sourceLine,
      });
    }
  }

  for (const node of doc.timeline) {
    if (node.kind === 'unknown') {
      issues.push({
        code: 'UNSUPPORTED_LINE',
        severity: 'warning',
        message: `Not a task, so it was left as written: ${node.text.trim()}`,
        line: node.sourceLine,
      });
      continue;
    }
    if (node.isEvent) continue;
    checkTask(node, null);
  }

  for (const suggestion of suggestParentDates(doc)) {
    const missing = suggestion.field;
    const present = missing === 'due' ? 'start' : 'due';
    const verb = missing === 'due' ? 'end' : 'begin';
    issues.push({
      code: 'PARENT_DATE_HINT',
      severity: 'info',
      message: `"${suggestion.text}" has a ${present} but no ${missing}; its dated subtasks ${verb} ${suggestion.value}.`,
      line: suggestion.line,
    });
  }

  return issues;

  function checkTask(task: TaskNode, datedAncestor: number | null): void {
    const { start, due } = task.dates;
    if (start && due && start > due) {
      issues.push({
        code: 'START_AFTER_DUE',
        severity: 'error',
        message: `"${task.text}" starts on ${start}, after its due date (${due}).`,
        line: task.sourceLine,
      });
    }
    if (task.checked && !task.cancelled && !task.dates.done) {
      issues.push({
        code: 'DONE_NO_DATE',
        severity: 'info',
        message: `"${task.text}" is checked off but has no ✅ completion date.`,
        line: task.sourceLine,
      });
    }
    if (task.checked) {
      issues.push({
        code: 'COMPLETED_IN_TIMELINE',
        severity: 'info',
        message: `"${task.text}" is closed but still in the main list. Run \`format\` to move it to the archive.`,
        line: task.sourceLine,
      });
    }

    // A dated parent forces its subtree into its partition; a child whose own
    // dates rule that partition out is likely a mistake.
    const p = part.get(task);
    if (datedAncestor !== null && p !== undefined) {
      const natural = clampPartition(datedAncestor, task, eventDates, n);
      if (natural !== p) {
        issues.push({
          code: 'CHILD_OUTSIDE_PARENT',
          severity: 'warning',
          message: `"${task.text}" is a subtask, but its dates fall outside the range set by its parent's dates.`,
          line: task.sourceLine,
        });
      }
    }

    const childAncestor = hasOwnDates(task) ? (p ?? null) : datedAncestor;
    for (const child of task.children) checkTask(child, childAncestor);
  }
}

/** Convenience: does the document have any error-level issue the formatter owns? */
export function hasBlockingErrors(issues: Issue[]): boolean {
  return issues.some((i) => i.severity === 'error');
}
