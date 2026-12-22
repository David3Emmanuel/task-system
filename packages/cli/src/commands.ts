/**
 * Command implementations, kept free of process/file concerns so they can be
 * unit-tested directly. Each command takes the current document text (when it
 * needs one), parsed args, and today's date (when it needs that), and returns a CommandResult describing what to
 * print, whether to write the file back, and the process exit code.
 *
 * Exit codes: 0 success, 1 validation/soft failure, 2 usage/hard error.
 */

import {
  parse,
  format,
  validate,
  hasBlockingErrors,
  add,
  set,
  rm,
  complete,
  cancel,
  unarchive,
  seededRng,
  walkAll,
  emptyDocument,
  isRealDate,
  OpError,
  type TaskDocument,
  type TaskNode,
  type Locator,
  type Issue,
  type IsoDate,
} from '@task-system/core';
import { optFlag, optString, UsageError, type ParsedArgs } from './args.js';
import { migrateMilestones } from './migrate.js';

export interface CommandResult {
  /** Text to print to stdout. */
  stdout: string;
  /** Text to print to stderr. */
  stderr?: string;
  /** New file contents to persist, or null to leave the file untouched. */
  write?: string | null;
  /** Process exit code. */
  code: number;
}

const ok = (stdout: string, write: string | null = null): CommandResult => ({
  stdout,
  write,
  code: 0,
});
const fail = (stderr: string, code = 2): CommandResult => ({ stdout: '', stderr, code });

/* -------------------------------------------------------------------------- */
/* locators + shared helpers                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Parse one positional locator: `@N` (1-based line, as `list` prints), `#id`,
 * or any other text as a case-insensitive substring.
 */
function locator(loc: string | undefined): Locator | null {
  if (loc === undefined || loc === '') return null;
  if (loc.startsWith('@')) {
    const n = Number(loc.slice(1));
    if (!Number.isInteger(n) || n < 1) return null;
    return { line: n - 1 };
  }
  if (loc.startsWith('#')) {
    const id = loc.slice(1);
    return id === '' ? null : { id };
  }
  return { match: loc };
}

/** Core lines are 0-based; everything the CLI prints is 1-based, like `@N`. */
function jsonIssues(issues: Issue[]): Issue[] {
  return issues.map((i) => (i.line === undefined ? i : { ...i, line: i.line + 1 }));
}

/** A date option, refused unless it is real. `''` is only meaningful to `set`. */
function optDate(args: ParsedArgs, key: string): IsoDate | undefined {
  const value = optString(args, key);
  if (value === undefined || isRealDate(value)) return value;
  throw new UsageError(`--${key} must be a real YYYY-MM-DD date, not "${value}".`);
}

function issuesReport(issues: Issue[], json: boolean): string {
  if (json) return JSON.stringify(jsonIssues(issues), null, 2);
  if (issues.length === 0) return 'No issues.';
  return issues
    .map((i) => {
      const at = i.line !== undefined ? `:${i.line + 1}` : '';
      return `${i.severity.toUpperCase()} ${i.code}${at} ${i.message}`;
    })
    .join('\n');
}

/** Serialize an op result: canonical text, plus --json envelope when asked. */
function opResult(doc: TaskDocument, json: boolean, today: IsoDate): CommandResult {
  const text = format(doc, { today });
  const issues = jsonIssues(validate(parse(text), { today }));
  if (json) {
    return ok(JSON.stringify({ text, issues }, null, 2), text);
  }
  return ok(text, text);
}

/* -------------------------------------------------------------------------- */
/* init / format / validate                                                    */
/* -------------------------------------------------------------------------- */

export function cmdInit(today: IsoDate): CommandResult {
  return ok(format(emptyDocument(), { today }));
}

/**
 * `format` prints the canonical text, or saves it (--write), verifies it
 * (--check), or dumps the AST (--ast).
 */
export function cmdFormat(text: string, args: ParsedArgs, today: IsoDate): CommandResult {
  const modes = ['write', 'check', 'ast'].filter((mode) => optFlag(args, mode));
  if (modes.length > 1) return fail('format: use only one of --write, --check, and --ast.');

  const doc = parse(text);
  if (optFlag(args, 'ast')) {
    const oneBased = (key: string, value: unknown) =>
      key === 'sourceLine' ? (value as number) + 1 : value;
    return ok(JSON.stringify(doc, oneBased, 2));
  }

  const canonical = format(doc, { today });
  if (optFlag(args, 'check')) {
    if (canonical === text) return ok('');
    return { stdout: '', stderr: 'Not canonical. Run `tsk format --write`.', code: 1 };
  }
  const issues = jsonIssues(validate(parse(canonical), { today }));
  const envelope = JSON.stringify({ text: canonical, issues }, null, 2);
  const json = optFlag(args, 'json');
  if (optFlag(args, 'write')) {
    return ok(json ? envelope : '', canonical === text ? null : canonical);
  }
  return ok(json ? envelope : canonical);
}

/**
 * `validate` reports issues. `--hints` narrows the report to parent-date hints;
 * the exit code still reflects the whole document, so a filter cannot turn a
 * failing file into a passing one.
 */
export function cmdValidate(text: string, args: ParsedArgs, today: IsoDate): CommandResult {
  const all = validate(parse(text), { today });
  const shown = optFlag(args, 'hints') ? all.filter((i) => i.code === 'PARENT_DATE_HINT') : all;
  return {
    stdout: issuesReport(shown, optFlag(args, 'json')),
    code: hasBlockingErrors(all) ? 1 : 0,
  };
}

/* -------------------------------------------------------------------------- */
/* list                                                                       */
/* -------------------------------------------------------------------------- */

const STATUSES = ['open', 'done', 'cancelled'] as const;
type Status = (typeof STATUSES)[number];

export function cmdList(text: string, args: ParsedArgs): CommandResult {
  const doc = parse(text);
  const json = optFlag(args, 'json');
  const rawStatus = optString(args, 'status');
  if (rawStatus !== undefined && !STATUSES.includes(rawStatus as Status)) {
    return fail(`list: --status must be one of ${STATUSES.join(', ')}.`);
  }
  const status = rawStatus as Status | undefined;

  const rows: {
    line?: number;
    checked: boolean;
    cancelled: boolean;
    event: boolean;
    text: string;
  }[] = [];
  const collect = (nodes: TaskNode[]) => {
    for (const n of nodes) {
      rows.push({
        line: n.sourceLine === undefined ? undefined : n.sourceLine + 1,
        checked: n.checked,
        cancelled: n.cancelled,
        event: n.isEvent,
        text: n.text,
      });
    }
  };
  collect([...walkAll(doc.timeline)]);
  if (doc.archive) collect([...walkAll(doc.archive)]);

  let filtered = rows;
  if (status === 'open') filtered = filtered.filter((r) => !r.checked);
  else if (status === 'done') filtered = filtered.filter((r) => r.checked);
  else if (status === 'cancelled') filtered = filtered.filter((r) => r.cancelled);

  if (json) return ok(JSON.stringify(filtered, null, 2));
  if (filtered.length === 0) return ok('(no tasks)');
  const body = filtered
    .map((r) => {
      const box = r.cancelled ? '[-]' : r.checked ? '[x]' : '[ ]';
      const marker = r.event ? '🚩 ' : '';
      const at = r.line !== undefined ? `${r.line}\t` : '\t';
      return `${at}${box} ${marker}${r.text}`;
    })
    .join('\n');
  return ok(body);
}

/* -------------------------------------------------------------------------- */
/* mutating commands                                                           */
/* -------------------------------------------------------------------------- */

export function cmdAdd(text: string, args: ParsedArgs, today: IsoDate): CommandResult {
  const body = args.positionals.join(' ').trim();
  if (!body) return fail('add: task text is required.');

  const isEvent = optFlag(args, 'event');
  const rawParent = optString(args, 'parent');
  if (isEvent && rawParent !== undefined) {
    return fail('add: a milestone is always top-level; drop --parent or --event.');
  }
  let parentLocator: Locator | undefined;
  if (rawParent !== undefined) {
    const parsed = locator(rawParent);
    if (!parsed) {
      return fail('add: --parent must be @line (1-based), #id, or text.');
    }
    parentLocator = parsed;
  }

  const doc = add(parse(text), {
    text: body,
    start: optDate(args, 'start'),
    due: optDate(args, 'due'),
    created: optDate(args, 'created'),
    isEvent,
    parent: parentLocator,
  });
  return opResult(doc, optFlag(args, 'json'), today);
}

export function cmdSet(text: string, args: ParsedArgs, today: IsoDate): CommandResult {
  const loc = locator(args.positionals[0]);
  if (!loc) return fail('set: a locator is required (@line, #id, or text).');
  const doc = set(parse(text), loc, {
    text: optString(args, 'text'),
    start: nullable(args, 'start'),
    due: nullable(args, 'due'),
    created: nullable(args, 'created'),
  });
  return opResult(doc, optFlag(args, 'json'), today);
}

/** A `--field ""` (empty) clears the field; absent leaves it unchanged. */
function nullable(args: ParsedArgs, key: string): string | null | undefined {
  return optString(args, key) === '' ? null : optDate(args, key);
}

export function cmdClose(text: string, args: ParsedArgs, today: IsoDate): CommandResult {
  const loc = locator(args.positionals[0]);
  if (!loc) return fail('close: a locator is required (@line, #id, or text).');

  const done = optDate(args, 'done');
  const isCancel = optFlag(args, 'cancel');
  if (done !== undefined && isCancel) {
    return fail('close: choose --done DATE or --cancel, not both.');
  }
  const seed = Number(optString(args, 'seed') ?? '1');
  if (!Number.isInteger(seed)) return fail('close: --seed must be a whole number.');

  const doc = parse(text);
  const rng = seededRng(seed);
  const next = isCancel
    ? cancel(doc, loc, { rng })
    : complete(doc, loc, { done: done ?? today, replaceDone: done !== undefined, rng });
  return opResult(next, optFlag(args, 'json'), today);
}

export function cmdReopen(text: string, args: ParsedArgs, today: IsoDate): CommandResult {
  const loc = locator(args.positionals[0]);
  if (!loc) return fail('reopen: a locator is required (@line, #id, or text).');
  return opResult(unarchive(parse(text), loc), optFlag(args, 'json'), today);
}

export function cmdRm(text: string, args: ParsedArgs, today: IsoDate): CommandResult {
  const loc = locator(args.positionals[0]);
  if (!loc) return fail('rm: a locator is required (@line, #id, or text).');
  const doc = rm(parse(text), loc, { recursive: optFlag(args, 'recursive') });
  return opResult(doc, optFlag(args, 'json'), today);
}

/** Map an error thrown by a command into a result; anything unexpected propagates. */
export function errorResult(command: string, err: unknown): CommandResult {
  if (err instanceof UsageError) return fail(`${command}: ${err.message}`);
  if (err instanceof OpError) return { stdout: '', stderr: `${err.code}: ${err.message}`, code: 1 };
  throw err;
}

/* -------------------------------------------------------------------------- */
/* migrate                                                                     */
/* -------------------------------------------------------------------------- */

/** Preview the `🏁` to `🚩` conversion, or save it with --write. */
export function cmdMigrate(text: string, args: ParsedArgs): CommandResult {
  const { text: migrated, changes } = migrateMilestones(text);
  if (changes.length === 0) return ok('No old milestones found.');
  const write = optFlag(args, 'write');
  const list = changes.map((c) => `${c.line}\t${c.before}\n\t${c.after}`).join('\n');
  const summary = write
    ? `Converted ${changes.length} line(s).`
    : `${changes.length} line(s) would change. Add --write to save.`;
  return ok(`${list}\n${summary}`, write ? migrated : null);
}

/**
 * What saving did, or declined to do, to repeating tasks ticked by hand. These
 * are easy to miss because the command was usually about another task.
 */
export function repeatNotes(before: string): string | undefined {
  const doc = parse(before);
  const ticked = new Set(
    [...walkAll(doc.timeline)].filter((t) => t.checked).map((t) => t.sourceLine),
  );
  const notes = validate(doc).filter(
    (i) => (i.code === 'REPEAT_ENDED' || i.code === 'UNREADABLE_REPEAT') && ticked.has(i.line),
  );
  return notes.length === 0 ? undefined : issuesReport(notes, false);
}
