/**
 * `tsk migrate`: turn old `🏁` milestones into `🚩` ones.
 *
 * It works on the raw text and touches nothing but the marker, so the change is
 * easy to review. `🏁 keep` and `🏁 delete` are the Obsidian Tasks plugin's "on
 * completion" field and are left alone.
 */

import { TASK_PREFIX } from '@task-system/core';

const OLD_MARKER = /🏁(?!\s*(?:keep|delete)\s*(?:$|[^\s\p{L}\p{N}]))/giu;

export interface MigratedLine {
  /** 1-based line number. */
  line: number;
  before: string;
  after: string;
}

export function migrateMilestones(text: string): { text: string; changes: MigratedLine[] } {
  const changes: MigratedLine[] = [];
  const lines = text.split('\n').map((before, i) => {
    if (!TASK_PREFIX.test(before)) return before;
    const after = before.replace(OLD_MARKER, '🚩');
    if (after !== before) {
      changes.push({ line: i + 1, before: before.trim(), after: after.trim() });
    }
    return after;
  });
  return { text: lines.join('\n'), changes };
}
