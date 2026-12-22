/**
 * Tolerant parser: reads arbitrary hand-edited Markdown (and Obsidian-flavored
 * task lines) into the TaskDocument AST. It never throws on odd input — lines it
 * cannot interpret are preserved as UnknownNode and pass through formatting
 * untouched and position-stable.
 *
 * Line model (see docs/format.md). After the `- [ ]` checkbox, the remainder is:
 *   - an optional 🚩 milestone marker (🏁 belongs to Obsidian Tasks),
 *   - recognized date fields (🛫 start, 📅 due, ✅ done, ➕ created) — emoji form
 *     canonical, ASCII/dataview form ([start:: DATE] etc.) also accepted,
 *   - tool props ([id::], [parent::], [section::]),
 *   - free description text, which may include unmodeled tokens (#tags, ⏫, 🔁)
 *     kept verbatim in their original relative order.
 * Recognized fields/props are extracted from anywhere on the line; a date field
 * requires the marker immediately followed by a real calendar date; anything else
 * stays in the text. First occurrence of a repeated field wins; later duplicates
 * are dropped.
 *
 * Nesting: leading whitespace (tab = 2 columns) determines depth via a stack;
 * a node attaches to the nearest strictly-shallower open task. The formatter
 * renormalizes indentation to one tab per level.
 *
 * Checkbox states: `[ ]` open, `[x]`/`[X]` done, `[-]` cancelled. Done and
 * cancelled are both closed; `checked` means closed and `cancelled` marks the
 * cancelled subset.
 *
 * Comments: a contiguous run of `%% … %%` lines (no blank line between them and
 * the task) binds to the task immediately below. An orphan comment run is kept
 * as unknown lines.
 */

import type { TaskDocument, TaskNode, TimelineNode, UnknownNode } from './model.js';
import { ARCHIVE_HEADER, EMOJI } from './model.js';
import { isRealDate } from './dates.js';

export const TASK_PREFIX = /^[\t ]*[-*+]\s+\[([ xX-])\]\s?/;
const INDENT_RE = /^[\t ]*/;

/** Per field: the emoji form or the ASCII/dataview form, with its value. */
const FIELD_PATTERNS: { field: keyof TaskNode['dates']; re: RegExp }[] = (
  ['start', 'due', 'done', 'created'] as const
).map((field) => {
  const date = String.raw`(\d{4}-\d{2}-\d{2})`;
  return {
    field,
    re: new RegExp(String.raw`${EMOJI[field]}\s*${date}|\[${field}::\s*${date}\]`, 'g'),
  };
});

const PROP_PATTERNS: { key: 'id' | 'parent' | 'section'; re: RegExp }[] = [
  { key: 'id', re: /\[id::\s*([^\]]+)\]/g },
  { key: 'parent', re: /\[parent::\s*([^\]]+)\]/g },
  { key: 'section', re: /\[section::\s*([^\]]+)\]/g },
];

/** Extract real dates (first wins), returning them and the residual text. */
function extractFields(content: string): { dates: TaskNode['dates']; rest: string } {
  const dates: TaskNode['dates'] = {};
  let rest = content;
  for (const { field, re } of FIELD_PATTERNS) {
    rest = rest.replace(re, (whole: string, emoji?: string, ascii?: string) => {
      const value = (emoji ?? ascii)!;
      if (!isRealDate(value)) return whole;
      dates[field] ??= value;
      return '';
    });
  }
  return { dates, rest };
}

/** Extract tool props, returning the props and the residual text. */
function extractProps(content: string): { props: TaskNode['props']; rest: string } {
  const props: TaskNode['props'] = {};
  let rest = content;
  for (const { key, re } of PROP_PATTERNS) {
    re.lastIndex = 0;
    const m = re.exec(rest);
    if (m) {
      props[key] = m[1]!.trim();
      rest = rest.slice(0, m.index) + rest.slice(m.index + m[0].length);
    }
  }
  return { props, rest };
}

function indentWidth(line: string): number {
  const ws = INDENT_RE.exec(line)?.[0] ?? '';
  let w = 0;
  for (const ch of ws) w += ch === '\t' ? 2 : 1;
  return w;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function isCommentLine(line: string): boolean {
  return line.trim().startsWith('%%');
}

export function parse(text: string): TaskDocument {
  const normalized = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();

  const doc: TaskDocument = { frontmatter: null, title: null, timeline: [], archive: null };
  let i = 0;

  // --- frontmatter ---
  if (lines[i]?.trim() === '---') {
    const body: string[] = [];
    let j = i + 1;
    while (j < lines.length && lines[j]!.trim() !== '---') {
      body.push(lines[j]!);
      j++;
    }
    if (j < lines.length) {
      doc.frontmatter = body.join('\n');
      i = j + 1;
    }
    // Unterminated frontmatter: fall through and let the lines parse as unknowns.
  }

  // --- title (first non-blank line, if it is an H1) ---
  while (i < lines.length && lines[i]!.trim() === '') i++;
  if (lines[i]?.startsWith('# ')) {
    doc.title = lines[i]!.slice(2).trim();
    i++;
  }

  // --- timeline / archive ---
  const stack: { node: TaskNode; indent: number }[] = [];
  let pending: string[] = [];
  let inArchive = false;

  const rootPush = (n: TimelineNode): void => {
    if (inArchive) (doc.archive ??= []).push(n);
    else doc.timeline.push(n);
  };
  const attach = (n: TimelineNode, indent: number): void => {
    while (stack.length > 0 && stack[stack.length - 1]!.indent >= indent) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent) parent.node.children.push(n);
    else rootPush(n);
  };

  for (; i < lines.length; i++) {
    const line = lines[i]!;

    if (line.trim() === '') {
      // A blank line ends a comment run. Pending comments are now orphaned
      // (no task directly below); preserve them as unknown lines, never drop.
      for (const c of pending) rootPushUnknown(c);
      pending = [];
      continue;
    }

    if (line.trim() === ARCHIVE_HEADER) {
      for (const c of pending) rootPushUnknown(c);
      pending = [];
      inArchive = true;
      stack.length = 0;
      continue;
    }

    if (isCommentLine(line)) {
      pending.push(line.trim());
      continue;
    }

    const m = TASK_PREFIX.exec(line);
    if (!m) {
      // Unknown line (stray header, prose, malformed bullet): preserve in place.
      const unknown: UnknownNode = { kind: 'unknown', text: line, sourceLine: i };
      // Flush any pending comments ahead of it as their own unknown lines.
      for (const c of pending) rootPushUnknown(c);
      pending = [];
      attach(unknown, indentWidth(line));
      continue;
    }

    const checked = m[1] !== ' ';
    const cancelled = m[1] === '-';
    const indent = indentWidth(line);
    let content = line.slice(m[0].length);

    let isEvent = false;
    if (content.includes(EMOJI.event)) {
      isEvent = true;
      content = content.split(EMOJI.event).join(' ');
    }

    const { props, rest: afterProps } = extractProps(content);
    const { dates, rest } = extractFields(afterProps);

    const node: TaskNode = {
      kind: 'task',
      isEvent,
      checked,
      cancelled,
      text: collapse(rest),
      dates,
      props,
      suffix: '',
      comments: pending,
      children: [],
      sourceLine: i,
    };
    pending = [];
    attach(node, indent);
    stack.push({ node, indent });
  }

  return doc;

  function rootPushUnknown(commentText: string): void {
    const un: UnknownNode = { kind: 'unknown', text: commentText };
    const parent = stack[stack.length - 1];
    if (parent) parent.node.children.push(un);
    else rootPush(un);
  }
}
