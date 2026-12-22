/**
 * Formatter: TaskDocument -> canonical Markdown (see docs/format.md).
 *
 * It closes ticked tasks, orders the rest by urgency, and writes every line in
 * the standard style. It may move a whole task but never splits, renames, or
 * reschedules one. Today's date is passed in and only used to record a closing.
 */

import type { IsoDate, TaskDocument, TaskNode, TimelineNode } from './model.js';
import { ARCHIVE_HEADER, EMOJI, isTask } from './model.js';
import { closeTicked } from './ops.js';
import { orderByUrgency, sortAroundUnknown } from './order.js';

/** Serialize a task node to its canonical line body (without indentation). */
export function serializeLine(node: TaskNode): string {
  const box = node.cancelled ? '[-]' : node.checked ? '[x]' : '[ ]';
  const parts: string[] = [`- ${box}`];
  if (node.isEvent) parts.push(EMOJI.event);
  if (node.text) parts.push(node.text);
  if (node.dates.start) parts.push(`${EMOJI.start} ${node.dates.start}`);
  if (node.dates.due) parts.push(`${EMOJI.due} ${node.dates.due}`);
  if (node.dates.done) parts.push(`${EMOJI.done} ${node.dates.done}`);
  if (node.dates.created) parts.push(`${EMOJI.created} ${node.dates.created}`);
  if (node.props.id) parts.push(`[id:: ${node.props.id}]`);
  if (node.props.parent) parts.push(`[parent:: ${node.props.parent}]`);
  if (node.props.section) parts.push(`[section:: ${node.props.section}]`);
  return parts.join(' ');
}

function renderNode(node: TimelineNode, depth: number, out: string[]): void {
  if (!isTask(node)) {
    out.push(node.text);
    return;
  }
  const indent = '\t'.repeat(depth);
  for (const comment of node.comments) out.push(`${indent}${comment}`);
  out.push(`${indent}${serializeLine(node)}`);
  for (const child of node.children) renderNode(child, depth + 1, out);
}

/**
 * Order archive roots by completion date, then text, with undated ones last. A
 * root whose `[parent::]` is another archived root moves back under it.
 */
function orderArchive(roots: readonly TimelineNode[]): TimelineNode[] {
  const byId = new Map<string, TaskNode>();
  for (const root of roots) {
    if (isTask(root) && root.props.id) byId.set(root.props.id, root);
  }

  const adopted = new Map<TaskNode, TaskNode[]>();
  const topLevel = roots.filter((root) => {
    if (!isTask(root) || !root.props.parent) return true;
    const parent = byId.get(root.props.parent);
    if (!parent || parent === root) return true;
    adopted.set(parent, [...(adopted.get(parent) ?? []), root]);
    return false;
  });

  const withAdopted = (node: TaskNode): TaskNode => ({
    ...node,
    children: [
      ...node.children,
      ...(adopted.get(node) ?? []).map((child) => {
        const { parent: _parent, ...props } = child.props;
        return { ...withAdopted(child), props };
      }),
    ],
  });

  const compare = (a: TaskNode, b: TaskNode): number => {
    const byDone = cmp(a.dates.done ?? '9999-99-99', b.dates.done ?? '9999-99-99');
    return byDone || cmp(a.text.toLowerCase(), b.text.toLowerCase());
  };
  return sortAroundUnknown(topLevel, (tasks) => tasks.sort(compare).map(withAdopted));
}

function cmp(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export interface FormatOptions {
  /** Recorded as the `✅` date of a ticked task that has none. */
  today: IsoDate;
}

export function format(doc: TaskDocument, { today }: FormatOptions): string {
  const { frontmatter, title, timeline, archive } = closeTicked(doc, { today });
  const regions: string[][] = [];

  if (frontmatter !== null) {
    regions.push(['---', ...(frontmatter === '' ? [] : frontmatter.split('\n')), '---']);
  }
  if (title !== null) regions.push([`# ${title}`]);
  if (timeline.length > 0) {
    const lines: string[] = [];
    for (const node of orderByUrgency(timeline)) renderNode(node, 0, lines);
    regions.push(lines);
  }
  if (archive !== null) {
    regions.push([ARCHIVE_HEADER]);
    const lines: string[] = [];
    for (const node of orderArchive(archive)) renderNode(node, 0, lines);
    if (lines.length > 0) regions.push(lines);
  }

  return regions.length === 0 ? '' : regions.map((lines) => lines.join('\n')).join('\n\n') + '\n';
}
