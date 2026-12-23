/**
 * Task operations: pure AST -> AST transforms.
 *
 * Every function takes a TaskDocument and returns a new one; inputs are never
 * mutated. The formatter owns ordering, so these only concern themselves with
 * structure: where a node lives (timeline or archive, and under which parent),
 * its fields, and the bookkeeping that lets `unarchive` undo a closing.
 *
 * No wall-clock: callers pass in any date that gets recorded.
 */

import type { IsoDate, TaskDocument, TaskNode, TimelineNode } from './model.js';
import { isTask, makeTask, walkAll } from './model.js';
import { isRealDate } from './dates.js';
import { mintId, seededRng, type Rng } from './ids.js';
import { hasRecurrence, nextDate, planRepeat, type Recurrence } from './recurrence.js';

/* -------------------------------------------------------------------------- */
/* Locators                                                                    */
/* -------------------------------------------------------------------------- */

/** How a caller points at a task. `line` is a 0-based source line. */
export type Locator = { line: number } | { id: string } | { match: string };

/** Result of a locate: the node plus enough context to splice it out. */
interface Located {
  node: TaskNode;
  /** The actual array the node lives in (real reference, safe to splice). */
  siblings: TimelineNode[];
  /** Index within `siblings`. */
  index: number;
  /** Parent task, or null when the node is a timeline/archive root. */
  parent: TaskNode | null;
  /** Which region the node was found in. */
  region: 'timeline' | 'archive';
}

function matchesLocator(node: TaskNode, loc: Locator): boolean {
  if ('line' in loc) return node.sourceLine === loc.line;
  if ('id' in loc) return node.props.id === loc.id;
  return node.text.toLowerCase().includes(loc.match.toLowerCase());
}

/** Every node matching `loc`, with the real container array so it can be spliced. */
function locateAll(
  siblings: TimelineNode[],
  loc: Locator,
  region: 'timeline' | 'archive',
  parent: TaskNode | null = null,
): Located[] {
  return siblings.flatMap((node, index) => {
    if (!isTask(node)) return [];
    const inside = locateAll(node.children, loc, region, node);
    return matchesLocator(node, loc)
      ? [{ node, siblings, index, parent, region }, ...inside]
      : inside;
  });
}

/** The one node matching `loc`, or null. Several matches are an error, never a guess. */
function locate(
  roots: TimelineNode[],
  loc: Locator,
  region: 'timeline' | 'archive',
): Located | null {
  const found = locateAll(roots, loc, region);
  if (found.length > 1) {
    const wanted = 'match' in loc ? `"${loc.match}"` : 'id' in loc ? `#${loc.id}` : 'That line';
    const list = found.map(({ node }) => {
      const line = node.sourceLine === undefined ? '' : `@${node.sourceLine + 1}\t`;
      return `  ${line}${node.text}`;
    });
    throw new OpError(
      'AMBIGUOUS',
      `${wanted} matches ${found.length} tasks. Nothing was changed. Pick one:\n${list.join('\n')}`,
    );
  }
  return found[0] ?? null;
}

/* -------------------------------------------------------------------------- */
/* Deep copy helpers                                                           */
/* -------------------------------------------------------------------------- */

function cloneTask(node: TaskNode): TaskNode {
  return {
    ...node,
    dates: { ...node.dates },
    props: { ...node.props },
    comments: [...node.comments],
    children: cloneTimeline(node.children),
  };
}

function cloneTimeline(nodes: TimelineNode[]): TimelineNode[] {
  return nodes.map((n) => (n.kind === 'task' ? cloneTask(n) : { ...n }));
}

function cloneDoc(doc: TaskDocument): TaskDocument {
  return {
    frontmatter: doc.frontmatter,
    title: doc.title,
    timeline: cloneTimeline(doc.timeline),
    archive: doc.archive ? cloneTimeline(doc.archive) : null,
  };
}

/** Every id currently used anywhere in the document (for uniqueness). */
function takenIds(doc: TaskDocument): Set<string> {
  const taken = new Set<string>();
  for (const node of walkAll(doc.timeline)) {
    if (node.props.id) taken.add(node.props.id);
  }
  if (doc.archive) {
    for (const node of walkAll(doc.archive)) {
      if (node.props.id) taken.add(node.props.id);
    }
  }
  return taken;
}

/** Ensure a node has an id, minting one if needed. Mutates the passed node. */
function ensureId(node: TaskNode, taken: Set<string>, rng: Rng): string {
  if (!node.props.id) node.props.id = mintId(taken, rng);
  return node.props.id;
}

/**
 * Move an already-detached node into the archive, recording `[parent::]` so
 * `unarchive` can restore it under its parent.
 */
function archiveNode(
  doc: TaskDocument,
  node: TaskNode,
  parent: TaskNode | null,
  taken: Set<string>,
  rng: Rng,
): void {
  if (parent) node.props.parent = ensureId(parent, taken, rng);
  if (doc.archive === null) doc.archive = [];
  doc.archive.push(node);
}

/* -------------------------------------------------------------------------- */
/* add                                                                         */
/* -------------------------------------------------------------------------- */

export interface AddOptions {
  text: string;
  start?: IsoDate;
  due?: IsoDate;
  created?: IsoDate;
  isEvent?: boolean;
  /** Attach as a child of the task matched by this locator. */
  parent?: Locator;
}

/**
 * Add a new task. Without `parent` it becomes a timeline root (placement is the
 * formatter's job, so we simply append). With `parent` it nests under the match.
 */
export function add(doc: TaskDocument, opts: AddOptions): TaskDocument {
  requireRealDates(opts);
  const next = cloneDoc(doc);
  const task = makeTask(opts.text, {
    isEvent: opts.isEvent ?? false,
    dates: {
      ...(opts.start ? { start: opts.start } : {}),
      ...(opts.due ? { due: opts.due } : {}),
      ...(opts.created ? { created: opts.created } : {}),
    },
  });

  if (opts.parent) {
    const found = locate(next.timeline, opts.parent, 'timeline');
    if (!found) throw new OpError('PARENT_NOT_FOUND', 'Parent task not found.');
    found.node.children.push(task);
  } else {
    next.timeline.push(task);
  }
  return next;
}

/* -------------------------------------------------------------------------- */
/* set                                                                         */
/* -------------------------------------------------------------------------- */

export interface SetOptions {
  text?: string;
  start?: IsoDate | null;
  due?: IsoDate | null;
  created?: IsoDate | null;
}

/** Update fields on a located task. A `null` field value clears it. */
export function set(doc: TaskDocument, loc: Locator, opts: SetOptions): TaskDocument {
  requireRealDates(opts);
  const next = cloneDoc(doc);
  const found =
    locate(next.timeline, loc, 'timeline') ??
    (next.archive ? locate(next.archive, loc, 'archive') : null);
  if (!found) throw new OpError('NOT_FOUND', 'Task not found.');

  const t = found.node;
  if (opts.text !== undefined) t.text = opts.text;
  applyDate(t.dates, 'start', opts.start);
  applyDate(t.dates, 'due', opts.due);
  applyDate(t.dates, 'created', opts.created);
  return next;
}

/** Refuse to write a date that does not exist. */
function requireRealDates(
  dates: Partial<Record<'start' | 'due' | 'created' | 'done', IsoDate | null>>,
): void {
  for (const key of ['start', 'due', 'created', 'done'] as const) {
    const value = dates[key];
    if (value != null && !isRealDate(value)) {
      throw new OpError('INVALID_DATE', `"${value}" is not a real YYYY-MM-DD date (${key}).`);
    }
  }
}

function applyDate(
  dates: TaskNode['dates'],
  key: 'start' | 'due' | 'created',
  value: IsoDate | null | undefined,
): void {
  if (value === undefined) return;
  if (value === null) delete dates[key];
  else dates[key] = value;
}

/* -------------------------------------------------------------------------- */
/* rm                                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Remove a task. By default a task with children is refused (to avoid silent
 * data loss); pass `recursive` to delete the whole subtree.
 */
export function rm(
  doc: TaskDocument,
  loc: Locator,
  { recursive = false }: { recursive?: boolean } = {},
): TaskDocument {
  const next = cloneDoc(doc);
  const found =
    locate(next.timeline, loc, 'timeline') ??
    (next.archive ? locate(next.archive, loc, 'archive') : null);
  if (!found) throw new OpError('NOT_FOUND', 'Task not found.');
  if (found.node.children.length > 0 && !recursive) {
    throw new OpError('HAS_CHILDREN', 'Task has children; pass recursive to remove the subtree.');
  }
  found.siblings.splice(found.index, 1);
  return next;
}

/* -------------------------------------------------------------------------- */
/* complete / cancel / unarchive                                               */
/* -------------------------------------------------------------------------- */

export interface CompleteOptions {
  /** Recorded as the `✅` date if the task has none. */
  done: IsoDate;
  /** Record `done` even over an existing `✅` date. */
  replaceDone?: boolean;
  /** Injectable RNG for deterministic id minting. */
  rng?: Rng;
}

export interface CancelOptions {
  /** Injectable RNG for deterministic id minting. */
  rng?: Rng;
}

/** Complete a task: record its `✅` date, create its next repeat, and archive it. */
export function complete(doc: TaskDocument, loc: Locator, opts: CompleteOptions): TaskDocument {
  requireRealDates(opts);
  const next = cloneDoc(doc);
  const { node, siblings, parent } = locateOpen(next, loc);
  const rng = opts.rng ?? seededRng(1);
  if (opts.replaceDone) delete node.dates.done;
  // A task that was cancelled is being completed after all.
  node.cancelled = false;
  if (!closeAsDone(next, node, siblings, parent, opts.done, rng)) {
    throw new OpError(
      'UNREADABLE_REPEAT',
      `The repeat rule in "${node.text}" is not one tsk can read, so it cannot create the next one. ` +
        'Change the rule, or cancel the task to end the series.',
    );
  }
  return next;
}

/** Cancel a task: mark it `[-]` and archive it. This ends a repeating series. */
export function cancel(doc: TaskDocument, loc: Locator, opts: CancelOptions = {}): TaskDocument {
  const next = cloneDoc(doc);
  const { node, siblings, parent } = locateOpen(next, loc);
  closeAsCancelled(next, node, siblings, parent, opts.rng ?? seededRng(1));
  return next;
}

/**
 * Close every task ticked by hand in the timeline, exactly as `complete` and
 * `cancel` would. `format` runs this first. A ticked task whose repeat rule is
 * unreadable is left where it is. Subtasks of a closed task close with it.
 */
export function closeTicked(
  doc: TaskDocument,
  { today, rng = seededRng(1) }: { today: IsoDate; rng?: Rng },
): TaskDocument {
  const next = cloneDoc(doc);
  // Collect before mutating, so newly created repeats are not visited.
  const ticked: { node: TaskNode; siblings: TimelineNode[]; parent: TaskNode | null }[] = [];
  const collect = (siblings: TimelineNode[], parent: TaskNode | null): void => {
    for (const node of siblings) {
      if (!isTask(node)) continue;
      if (node.checked) ticked.push({ node, siblings, parent });
      else collect(node.children, node);
    }
  };
  collect(next.timeline, null);
  for (const { node, siblings, parent } of ticked) {
    if (node.cancelled) closeAsCancelled(next, node, siblings, parent, rng);
    else closeAsDone(next, node, siblings, parent, today, rng);
  }
  return next;
}

function locateOpen(doc: TaskDocument, loc: Locator): Located {
  const found = locate(doc.timeline, loc, 'timeline');
  if (!found) throw new OpError('NOT_FOUND', 'Task not found in the timeline.');
  return found;
}

/** Close as done. Returns false, changing nothing, if the repeat rule is unreadable. */
function closeAsDone(
  doc: TaskDocument,
  node: TaskNode,
  siblings: TimelineNode[],
  parent: TaskNode | null,
  done: IsoDate,
  rng: Rng,
): boolean {
  const plan = planRepeat(node, siblings);
  if (plan.kind === 'unreadable') return false;
  // The next repeat takes this one's place, so undated tasks stuck to it stay put.
  const replacement = plan.kind === 'create' ? [makeNextRepeat(doc, node, plan.rule)] : [];
  siblings.splice(siblings.indexOf(node), 1, ...replacement);
  node.checked = true;
  node.cancelled = false;
  node.dates.done ??= done;
  closeSubtasks(node);
  archiveNode(doc, node, parent, takenIds(doc), rng);
  return true;
}

function closeAsCancelled(
  doc: TaskDocument,
  node: TaskNode,
  siblings: TimelineNode[],
  parent: TaskNode | null,
  rng: Rng,
): void {
  siblings.splice(siblings.indexOf(node), 1);
  node.checked = true;
  node.cancelled = true;
  delete node.dates.done;
  closeSubtasks(node);
  archiveNode(doc, node, parent, takenIds(doc), rng);
}

/**
 * Close whatever is still open under a closed task, the same way it was closed.
 * Subtasks that were already closed keep their own state.
 */
function closeSubtasks(parent: TaskNode): void {
  for (const child of parent.children) {
    if (!isTask(child)) continue;
    if (!child.checked) {
      child.checked = true;
      child.cancelled = parent.cancelled;
    }
    if (child.cancelled) delete child.dates.done;
    else child.dates.done ??= parent.dates.done;
    closeSubtasks(child);
  }
}

/**
 * Reopen a task and the subtasks that closed with it: those with the same state
 * and `✅` date. Subtasks closed separately stay closed.
 */
function reopenWithSubtasks(node: TaskNode): void {
  for (const child of node.children) {
    if (
      isTask(child) &&
      child.checked &&
      child.cancelled === node.cancelled &&
      child.dates.done === node.dates.done
    ) {
      reopenWithSubtasks(child);
    }
  }
  node.checked = false;
  node.cancelled = false;
  delete node.dates.done;
}

/**
 * Build the next open repeat: same text, comments, and subtasks, with start and
 * due dates moved forward by the rule. Subtasks already ticked off and archived
 * come back too. Cancelled ones do not, nor do repeating ones whose own next
 * repeat is already there.
 */
function makeNextRepeat(doc: TaskDocument, node: TaskNode, rule: Recurrence): TaskNode {
  const dates: TaskNode['dates'] = {};
  if (node.dates.start) dates.start = nextDate(node.dates.start, rule);
  if (node.dates.due) dates.due = nextDate(node.dates.due, rule);

  const current = node.children.filter(
    (child) =>
      !isTask(child) ||
      !child.checked ||
      (!child.cancelled && planRepeat(child, node.children).kind !== 'exists'),
  );
  const archived = (doc.archive ?? []).filter(
    (other) =>
      isTask(other) &&
      node.props.id !== undefined &&
      other.props.parent === node.props.id &&
      !other.cancelled &&
      !hasRecurrence(other.text),
  );
  return makeTask(node.text, {
    isEvent: node.isEvent,
    dates,
    comments: [...node.comments],
    children: [...current, ...archived].map((child) =>
      isTask(child) ? makeNextRepeat(doc, child, rule) : { ...child },
    ),
  });
}

/**
 * Unarchive a task: undo `complete` (or `cancel`). Clears `[x]`/`[-]` and
 * `✅` and moves the subtree back to the timeline, restoring its parent via
 * `[parent::]`. Unarchiving a task whose ancestor is still archived is an
 * error — unarchive the ancestor first.
 */
export function unarchive(doc: TaskDocument, loc: Locator): TaskDocument {
  const next = cloneDoc(doc);
  if (!next.archive) throw new OpError('NO_ARCHIVE', 'Document has no archive.');

  const found = locate(next.archive, loc, 'archive');
  if (!found) throw new OpError('NOT_FOUND', 'Task not found in the archive.');
  if (found.parent) {
    throw new OpError(
      'ANCESTOR_ARCHIVED',
      'This task is nested under another archived task; unarchive the ancestor first.',
    );
  }

  const node = found.node;
  found.siblings.splice(found.index, 1);
  if (next.archive.length === 0) next.archive = null;

  reopenWithSubtasks(node);

  const parentId = node.props.parent;
  delete node.props.parent;
  delete node.props.section;

  if (parentId) {
    const parent = locate(next.timeline, { id: parentId }, 'timeline');
    if (!parent) {
      throw new OpError(
        'PARENT_MISSING',
        `Parent [${parentId}] is not in the timeline; cannot re-nest.`,
      );
    }
    parent.node.children.push(node);
  } else {
    // The formatter orders the whole timeline canonically; position is irrelevant.
    next.timeline.push(node);
  }
  return next;
}

/* -------------------------------------------------------------------------- */
/* events                                                                      */
/* -------------------------------------------------------------------------- */

/** Add an event (milestone). Events are always timeline roots. */
export function addEvent(doc: TaskDocument, text: string, due: IsoDate): TaskDocument {
  return add(doc, { text, due, isEvent: true });
}

/** Remove an event by locator. Events never have children, so no recursion. */
export function removeEvent(doc: TaskDocument, loc: Locator): TaskDocument {
  const next = cloneDoc(doc);
  const found = locate(next.timeline, loc, 'timeline');
  if (!found || !found.node.isEvent) {
    throw new OpError('EVENT_NOT_FOUND', 'Event not found.');
  }
  found.siblings.splice(found.index, 1);
  return next;
}

/* -------------------------------------------------------------------------- */
/* errors                                                                      */
/* -------------------------------------------------------------------------- */

export class OpError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
    this.name = 'OpError';
  }
}
