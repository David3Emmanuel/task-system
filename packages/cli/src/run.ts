/**
 * Dispatch layer: turn an argv array into a CommandResult. IO is injected so
 * tests drive the CLI with an in-memory filesystem and never spawn a process.
 */

import { parseArgs, UsageError, type OptionSpec, type ParsedArgs } from './args.js';
import {
  cmdAdd,
  cmdClose,
  cmdFormat,
  cmdInit,
  cmdList,
  cmdMigrate,
  cmdReopen,
  cmdRm,
  cmdSet,
  cmdValidate,
  errorResult,
  repeatNotes,
  type CommandResult,
} from './commands.js';

/** Injectable IO surface. */
export interface Io {
  readText(path: string): string;
  writeTextAtomic(path: string, text: string): void;
  fileExists(path: string): boolean;
  /** Today as `YYYY-MM-DD` in the user's time zone. */
  today(): string;
}

interface Command extends OptionSpec {
  /** Most arguments allowed after the file. */
  args: number;
  run: (text: string, args: ParsedArgs, today: string) => CommandResult;
}

/** Commands that operate on a file argument (everything except `init`). */
const COMMANDS: Record<string, Command | undefined> = {
  format: { args: 0, flags: ['write', 'check', 'ast', 'json'], run: cmdFormat },
  validate: { args: 0, flags: ['hints', 'json'], run: cmdValidate },
  list: {
    args: 0,
    flags: ['overdue', 'json'],
    values: ['status', 'due-before'],
    run: cmdList,
  },
  add: {
    args: Infinity,
    flags: ['event', 'dry-run', 'json'],
    values: ['start', 'due', 'created', 'parent'],
    run: cmdAdd,
  },
  set: {
    args: 1,
    flags: ['dry-run', 'json'],
    values: ['text', 'start', 'due', 'created'],
    run: cmdSet,
  },
  close: { args: 1, flags: ['cancel', 'dry-run', 'json'], values: ['done', 'seed'], run: cmdClose },
  reopen: { args: 1, flags: ['dry-run', 'json'], run: cmdReopen },
  rm: { args: 1, flags: ['recursive', 'dry-run', 'json'], run: cmdRm },
  migrate: { args: 0, flags: ['write'], run: cmdMigrate },
};

const USAGE = `tsk <command> [file] [options]

Commands:
  init                                   print an empty canonical document
  format <file> [--write|--check|--ast] [--json]
                                         preview, save, verify, or dump the AST
  validate <file> [--hints] [--json]     report issues (exit 1 on error)
  list <file> [--status open|done|cancelled] [--overdue] [--due-before D] [--json]
                                         list tasks; date filters show open ones
  add <file> "<text>" [--start D --due D --created D --parent LOC] [--event] [--json]
  set <file> LOC [--text T --start D --due D --created D] [--json]
  close <file> LOC [--done D | --cancel] [--seed N] [--json]
                                         archive a task (done today by default)
  reopen <file> LOC [--json]             move an archived task back to the timeline
  rm <file> LOC [--recursive] [--json]   remove a task or milestone
  migrate <file> [--write]               convert old 🏁 milestones to 🚩
  serve <file> [--port N] [--format]     serve the web app backed by <file>

LOC is @N (a line number, as \`list\` prints), #id, or case-insensitive text.
add, set, close, reopen, and rm print what changed; --dry-run saves nothing.
Dates are YYYY-MM-DD; in \`set\`, an empty value (--due "") clears one.`;

export function run(argv: string[], io: Io): CommandResult {
  const [name, ...rest] = argv;
  if (!name || name === 'help' || name === '--help' || rest.includes('--help')) {
    return { stdout: USAGE, code: name ? 0 : 2 };
  }
  if (name === 'init') return cmdInit(io.today());

  const command = Object.hasOwn(COMMANDS, name) ? COMMANDS[name] : undefined;
  if (!command) return { stdout: '', stderr: `Unknown command: ${name}\n\n${USAGE}`, code: 2 };

  try {
    const { positionals, options } = parseArgs(rest, command);
    const [filePath, ...args] = positionals;
    if (!filePath) throw new UsageError('a file path is required.');
    if (!io.fileExists(filePath)) throw new UsageError(`file not found: ${filePath}`);
    if (args.length > command.args) {
      const extra = args.slice(command.args).join(' ');
      throw new UsageError(`unexpected argument: ${extra} (put quotes around text with spaces)`);
    }

    const text = io.readText(filePath);
    const result = command.run(text, { positionals: args, options }, io.today());
    if (result.write != null) {
      if (name !== 'migrate') result.stderr ??= repeatNotes(text);
      if (options['dry-run']) {
        if (!options.json) result.stdout = `Dry run, nothing saved:\n${result.stdout}`;
        return { ...result, write: null };
      }
      io.writeTextAtomic(filePath, result.write);
    }
    return result;
  } catch (err) {
    return errorResult(name, err);
  }
}
