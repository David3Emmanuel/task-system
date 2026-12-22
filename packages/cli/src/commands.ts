/**
 * Command implementations, kept free of process/file concerns so they can be
 * unit-tested directly. Each command takes the current document text (when it
 * needs one) plus parsed args and returns a CommandResult describing what to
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
  archiveInTimeline,
  seededRng,
  walkAll,
  emptyDocument,
  suggestParentDates,
  OpError,
  type TaskDocument,
  type TaskNode,
  type Locator,
  type Issue,
} from '@task-system/core';
import { optFlag, optString, type ParsedArgs } from './args.js';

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

function issuesReport(issues: Issue[], json: boolean): string {
  if (json) return JSON.stringify(issues, null, 2);
  if (issues.length === 0) return 'No issues.';
  return issues
    .map((i) => {
      const at = i.line !== undefined ? `:${i.line + 1}` : '';
      return `${i.severity.toUpperCase()} ${i.code}${at} ${i.message}`;
    })
    .join('\n');
}

/** Serialize an op result: canonical text, plus --json envelope when asked. */
function opResult(doc: TaskDocument, json: boolean): CommandResult {
  const text = format(doc);
  const issues = validate(parse(text));
  if (json) {
    return ok(JSON.stringify({ text, issues }, null, 2), text);
  }
  return ok(text, text);
}

/* -------------------------------------------------------------------------- */
/* init / format / validate                                                    */
/* -------------------------------------------------------------------------- */

export function cmdInit(): CommandResult {
  return ok(format(emptyDocument()));
}

/** `--order --json` envelope: the preview plus what inference suggested. */
function orderEnvelope(text: string, base: TaskDocument): string {
  const issues = validate(parse(text));
  const applied = suggestParentDates(base);
  return JSON.stringify({ text, issues, applied }, null, 2);
}

/**
 * `format` owns every text-emitting mode: canonicalize (default, --write,
 * --check), dump the AST (--ast), or place by inferred parent dates (--order).
 * `--order` previews; `--order --write` persists that preview.
 */
export function cmdFormat(text: string, args: ParsedArgs): CommandResult {
  const ast = optFlag(args, 'ast');
  const order = optFlag(args, 'order');
  const check = optFlag(args, 'check');
  const write = optFlag(args, 'write');
  const json = optFlag(args, 'json');

  // --write combines only with --order; --ast and --check stand alone.
  if ((ast && (order || check || write)) || (check && (order || write))) {
    return fail('format: --ast and --check stand alone; --write combines only with --order.');
  }

  if (ast) return ok(JSON.stringify(parse(text), null, 2));

  const doc = parse(text);

  if (order) {
    // Inferred dates choose event sections only; they are never serialized.
    // `applied` is computed on the archived document, which is what renders.
    const base = archiveInTimeline(doc);
    const out = format(base, { inferOrder: true });
    if (write) {
      // Persist the preview. Since inferred dates only narrow a task's legal
      // range, the written text stays a fixed point of plain `format`.
      return {
        stdout: json ? orderEnvelope(out, base) : '',
        write: out === text ? null : out,
        code: 0,
      };
    }
    if (json) return ok(orderEnvelope(out, base));
    return ok(out);
  }

  const canonical = format(doc);
  if (check) {
    if (canonical === text) return ok('');
    return { stdout: '', stderr: 'Not canonical. Run `tsk format --write`.', code: 1 };
  }
  if (write) {
    return { stdout: '', write: canonical === text ? null : canonical, code: 0 };
  }
  return ok(canonical);
}

/**
 * `validate` reports issues. `--hints` narrows the report to parent-date hints;
 * the exit code still reflects the whole document, so a filter cannot turn a
 * failing file into a passing one.
 */
export function cmdValidate(text: string, args: ParsedArgs): CommandResult {
  const all = validate(parse(text));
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
        line: n.sourceLine,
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
      const marker = r.event ? '🏁 ' : '';
      const at = r.line !== undefined ? `${r.line + 1}\t` : '\t';
      return `${at}${box} ${marker}${r.text}`;
    })
    .join('\n');
  return ok(body);
}

/* -------------------------------------------------------------------------- */
/* mutating commands                                                           */
/* -------------------------------------------------------------------------- */

export function cmdAdd(text: string, args: ParsedArgs): CommandResult {
  const body = args.positionals.join(' ').trim();
  if (!body) return fail('add: task text is required.');

  const rawParent = optString(args, 'parent');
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
    start: optString(args, 'start'),
    due: optString(args, 'due'),
    created: optString(args, 'created'),
    isEvent: optFlag(args, 'event'),
    parent: parentLocator,
  });
  return opResult(doc, optFlag(args, 'json'));
}

export function cmdSet(text: string, args: ParsedArgs): CommandResult {
  const loc = locator(args.positionals[0]);
  if (!loc) return fail('set: a locator is required (@line, #id, or text).');
  const doc = set(parse(text), loc, {
    text: optString(args, 'text'),
    start: nullable(args, 'start'),
    due: nullable(args, 'due'),
    created: nullable(args, 'created'),
  });
  return opResult(doc, optFlag(args, 'json'));
}

/** A `--field ""` (empty) clears the field; absent leaves it unchanged. */
function nullable(args: ParsedArgs, key: string): string | null | undefined {
  const v = optString(args, key);
  if (v === undefined) return undefined;
  return v === '' ? null : v;
}

export function cmdClose(text: string, args: ParsedArgs): CommandResult {
  const loc = locator(args.positionals[0]);
  if (!loc) return fail('close: a locator is required (@line, #id, or text).');

  const done = optString(args, 'done');
  const isCancel = optFlag(args, 'cancel');
  if (done !== undefined && isCancel) {
    return fail('close: choose --done DATE or --cancel, not both.');
  }
  if (done === undefined && !isCancel) {
    return fail('close: --done DATE or --cancel is required.');
  }

  const seed = Number(optString(args, 'seed') ?? '1');
  const doc = parse(text);
  const next = isCancel
    ? cancel(doc, loc, { rng: seededRng(seed) })
    : complete(doc, loc, { done: done!, rng: seededRng(seed) });
  return opResult(next, optFlag(args, 'json'));
}

export function cmdReopen(text: string, args: ParsedArgs): CommandResult {
  const loc = locator(args.positionals[0]);
  if (!loc) return fail('reopen: a locator is required (@line, #id, or text).');
  return opResult(unarchive(parse(text), loc), optFlag(args, 'json'));
}

export function cmdRm(text: string, args: ParsedArgs): CommandResult {
  const loc = locator(args.positionals[0]);
  if (!loc) return fail('rm: a locator is required (@line, #id, or text).');
  const doc = rm(parse(text), loc, { recursive: optFlag(args, 'recursive') });
  return opResult(doc, optFlag(args, 'json'));
}

/** Map an OpError thrown by a command into a soft failure result. */
export function opErrorResult(err: unknown): CommandResult {
  if (err instanceof OpError) return { stdout: '', stderr: `${err.code}: ${err.message}`, code: 1 };
  throw err;
}
