/**
 * Read-only parent date suggestions.
 *
 * A parent with exactly one of `🛫 start` / `📅 due` can often have the missing
 * side inferred from its open subtasks: the parent spans from its earliest
 * descendant date to its latest. This module only reports those suggestions;
 * nothing here mutates the document, and `format` never applies them.
 *
 * Scope:
 *  - only open, non-event timeline tasks are candidates;
 *  - only open descendants contribute (closed subtrees are archived by
 *    `format`, so they are not part of the live span);
 *  - a single-date descendant contributes that date to both ends;
 *  - a suggestion that would invert the parent's dates is suppressed.
 */

import type { IsoDate, TaskDates, TaskDocument, TaskNode, TimelineNode } from './model.js';

export interface ParentDateSuggestion {
  /** 0-based source line when parsed from a file. */
  line?: number;
  text: string;
  /** The missing field that could be filled in. */
  field: 'start' | 'due';
  value: IsoDate;
}

interface Span {
  min?: IsoDate;
  max?: IsoDate;
}

/** Internal form: keeps the node so callers can build a placement map. */
interface NodeSuggestion {
  node: TaskNode;
  field: 'start' | 'due';
  value: IsoDate;
}

function minIso(a: IsoDate | undefined, b: IsoDate | undefined): IsoDate | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return a < b ? a : b;
}

function maxIso(a: IsoDate | undefined, b: IsoDate | undefined): IsoDate | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return a > b ? a : b;
}

/**
 * Visit a task, collecting suggestions in `out` and returning the date span
 * covered by the task and its open descendants (for its ancestors).
 */
function visit(node: TaskNode, out: NodeSuggestion[]): Span {
  let descendantMin: IsoDate | undefined;
  let descendantMax: IsoDate | undefined;

  for (const child of node.children as unknown as TimelineNode[]) {
    if (child.kind !== 'task' || child.checked) continue;
    const span = visit(child, out);
    descendantMin = minIso(descendantMin, span.min);
    descendantMax = maxIso(descendantMax, span.max);
  }

  // Evaluate before adding this task's own dates: the suggestion is about the
  // descendants, not the parent's existing date.
  if (!node.checked && !node.isEvent) {
    const { start, due } = node.dates;
    if (start !== undefined && due === undefined && descendantMax !== undefined) {
      if (descendantMax >= start) {
        out.push({ node, field: 'due', value: descendantMax });
      }
    } else if (due !== undefined && start === undefined && descendantMin !== undefined) {
      if (descendantMin <= due) {
        out.push({ node, field: 'start', value: descendantMin });
      }
    }
  }

  return {
    min: minIso(descendantMin, node.dates.start ?? node.dates.due),
    max: maxIso(descendantMax, node.dates.due ?? node.dates.start),
  };
}

/** All node-level suggestions, in source order. */
function collectSuggestions(doc: TaskDocument): NodeSuggestion[] {
  const out: NodeSuggestion[] = [];
  for (const node of doc.timeline) {
    if (node.kind === 'task') visit(node, out);
  }
  return out.sort(
    (a, b) =>
      (a.node.sourceLine ?? Number.MAX_SAFE_INTEGER) -
      (b.node.sourceLine ?? Number.MAX_SAFE_INTEGER),
  );
}

/** Return the parent dates that its open subtasks imply, in source order. */
export function suggestParentDates(doc: TaskDocument): ParentDateSuggestion[] {
  return collectSuggestions(doc).map((s) => ({
    line: s.node.sourceLine,
    text: s.node.text,
    field: s.field,
    value: s.value,
  }));
}

/**
 * Effective dates keyed by the original node, used only for event-section
 * placement in `formatWithInferredOrder`. The returned dates are never
 * serialized; nodes without a suggestion are absent.
 */
export function inferPlacementDates(doc: TaskDocument): Map<TaskNode, TaskDates> {
  const map = new Map<TaskNode, TaskDates>();
  for (const s of collectSuggestions(doc)) {
    map.set(s.node, { ...s.node.dates, [s.field]: s.value });
  }
  return map;
}
