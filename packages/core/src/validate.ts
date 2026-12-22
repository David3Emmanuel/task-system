/**
 * Validation: reports issues without changing the document. The codes are listed
 * in docs/format.md.
 *
 * Severities:
 *  - error: violates a hard invariant. Never depends on today's date.
 *  - warning: preserved but suspicious.
 *  - info: allowed but noteworthy.
 */

import type { IsoDate, TaskDocument, TaskNode, TimelineNode } from './model.js';
import { EMOJI, isTask, walkAll } from './model.js';
import { ownDate } from './dates.js';
import { hasRecurrence, parseRecurrence, planRepeat } from './recurrence.js';
import { suggestParentDates } from './infer.js';

export type Severity = 'error' | 'warning' | 'info';

export interface Issue {
  code: string;
  severity: Severity;
  message: string;
  /** 0-based source line when known. */
  line?: number;
}

export interface ValidateOptions {
  /** Enables the checks that compare against today. */
  today?: IsoDate;
}

/** The parser removes readable dates, so a marker still in the text has none. */
const LEFTOVER_DATE = new RegExp(
  `${EMOJI.start}|${EMOJI.due}|${EMOJI.done}|${EMOJI.created}|\\[(?:start|due|done|created)::`,
);

export function validate(doc: TaskDocument, { today }: ValidateOptions = {}): Issue[] {
  const issues: Issue[] = [];
  const report = (
    severity: Severity,
    code: string,
    node: { sourceLine?: number },
    message: string,
  ): void => {
    issues.push({ code, severity, message, line: node.sourceLine });
  };

  checkList(doc.timeline, {});

  for (const task of walkAll([...doc.timeline, ...(doc.archive ?? [])])) {
    if (LEFTOVER_DATE.test(task.text)) {
      report(
        'warning',
        'INVALID_DATE',
        task,
        `"${task.text}" has a date marker that is not followed by a real YYYY-MM-DD date.`,
      );
    }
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

  function checkList(
    siblings: readonly TimelineNode[],
    bounds: { start?: IsoDate; due?: IsoDate },
  ): void {
    for (const node of siblings) {
      if (!isTask(node)) {
        report(
          'warning',
          'UNSUPPORTED_LINE',
          node,
          `Not a task, so it was left as written: ${node.text.trim()}`,
        );
        continue;
      }
      checkTask(node, siblings, bounds);
      checkList(node.children, {
        start: node.dates.start ?? bounds.start,
        due: node.dates.due ?? bounds.due,
      });
    }
  }

  function checkTask(
    task: TaskNode,
    siblings: readonly TimelineNode[],
    bounds: { start?: IsoDate; due?: IsoDate },
  ): void {
    const { start, due } = task.dates;
    if (task.isEvent && !due) {
      report(
        'error',
        'EVENT_NO_DATE',
        task,
        `Milestone "${task.text}" has no date. Add a 📅 date so it can be placed.`,
      );
    }
    if (task.isEvent && !task.checked && due && today && due < today) {
      report(
        'info',
        'PASSED_MILESTONE',
        task,
        `Milestone "${task.text}" passed on ${due} but is still open.`,
      );
    }
    if (start && due && start > due) {
      report(
        'error',
        'START_AFTER_DUE',
        task,
        `"${task.text}" starts on ${start}, after its due date (${due}).`,
      );
    }
    if (task.checked && !task.cancelled && !task.dates.done) {
      report(
        'info',
        'DONE_NO_DATE',
        task,
        `"${task.text}" is checked off but has no ✅ completion date.`,
      );
    }
    if (task.checked) {
      report(
        'info',
        'COMPLETED_IN_TIMELINE',
        task,
        `"${task.text}" is closed but still in the main list. Run \`format\` to move it to the archive.`,
      );
    }
    if (!task.cancelled && hasRecurrence(task.text) && !parseRecurrence(task.text)) {
      report(
        'warning',
        'UNREADABLE_REPEAT',
        task,
        `The repeat rule in "${task.text}" is not one tsk can read, so it cannot create the next one.`,
      );
    }
    if (task.checked && !task.cancelled && planRepeat(task, siblings).kind === 'ended') {
      report(
        'warning',
        'REPEAT_ENDED',
        task,
        `"${task.text}" was ticked elsewhere and has no next repeat, so its series has ended.`,
      );
    }

    const first = start ?? due;
    const last = ownDate(task);
    if (
      (bounds.start && first && first < bounds.start) ||
      (bounds.due && last && last > bounds.due)
    ) {
      report(
        'warning',
        'CHILD_OUTSIDE_PARENT',
        task,
        `"${task.text}" is a subtask, but its dates fall outside its parent's dates.`,
      );
    }
  }
}

/** Convenience: does the document have any error-level issue? */
export function hasBlockingErrors(issues: Issue[]): boolean {
  return issues.some((i) => i.severity === 'error');
}
