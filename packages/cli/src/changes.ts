/**
 * What an edit did to a note, as the lines that went and the lines that came.
 * A line that only moved is not a change.
 */

import { ARCHIVE_HEADER } from '@task-system/core';

/** Non-blank lines by their content, each with its 1-based line numbers. */
function index(text: string): Map<string, number[]> {
  const lines = new Map<string, number[]>();
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === '' || line === ARCHIVE_HEADER) return;
    lines.set(line, [...(lines.get(line) ?? []), i + 1]);
  });
  return lines;
}

function missingFrom(a: Map<string, number[]>, b: Map<string, number[]>, sign: string): string[] {
  return [...a]
    .flatMap(([line, at]) => at.slice(b.get(line)?.length ?? 0).map((n) => ({ n, line })))
    .sort((x, y) => x.n - y.n)
    .map(({ n, line }) => `${sign} @${n}\t${line}`);
}

/** Removed lines with their old numbers, then added lines with their new ones. */
export function describeChanges(before: string, after: string): string {
  const [old, now] = [index(before), index(after)];
  const changes = [...missingFrom(old, now, '-'), ...missingFrom(now, old, '+')];
  return changes.length === 0 ? 'No lines changed.' : changes.join('\n');
}
