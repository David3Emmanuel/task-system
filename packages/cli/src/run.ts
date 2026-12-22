/**
 * Dispatch layer: turn an argv array into a CommandResult. IO is injected so
 * tests drive the CLI with an in-memory filesystem and never spawn a process.
 */

import { parseArgs } from './args.js';
import {
  cmdAdd,
  cmdClose,
  cmdFormat,
  cmdInit,
  cmdList,
  cmdReopen,
  cmdRm,
  cmdSet,
  cmdValidate,
  opErrorResult,
  type CommandResult,
} from './commands.js';

/** Injectable IO surface. */
export interface Io {
  readText(path: string): string;
  writeTextAtomic(path: string, text: string): void;
  fileExists(path: string): boolean;
}

/** Commands that operate on a file argument (everything except `init`). */
const FILE_COMMANDS = new Set([
  'format',
  'validate',
  'list',
  'add',
  'set',
  'close',
  'reopen',
  'rm',
]);

const USAGE = `tsk <command> [file] [options]

Commands:
  init                                   print an empty canonical document
  format <file> [--write [--order]|--check|--ast|--order] [--json]
                                         canonicalize, verify, dump the AST, or
                                         place by inferred dates (--write persists)
  validate <file> [--hints] [--json]     report constraint issues (exit 1 on error)
  list <file> [--status open|done|cancelled] [--json]
                                         list tasks
  add <file> "<text>" [--start D --due D --created D --parent LOC] [--event] [--json]
  set <file> LOC [--text T --start D --due D --created D] [--json]
  close <file> LOC (--done D | --cancel) [--seed N] [--json]
  reopen <file> LOC [--json]             move an archived task back to the timeline
  rm <file> LOC [--recursive] [--json]   remove a task (or an event)
  serve <file> [--port N] [--format]     serve the web app backed by <file>

LOC is @N (1-based line, as \`list\` prints), #id, or case-insensitive text.
Dates are ISO YYYY-MM-DD.`;

export function run(argv: string[], io: Io): CommandResult {
  const [command, ...rest] = argv;
  if (!command || command === 'help' || command === '--help') {
    return { stdout: USAGE, code: command ? 0 : 2 };
  }

  if (command === 'init') {
    return cmdInit();
  }

  if (!FILE_COMMANDS.has(command)) {
    return { stdout: '', stderr: `Unknown command: ${command}\n\n${USAGE}`, code: 2 };
  }

  const filePath = rest[0];
  if (!filePath) return { stdout: '', stderr: `${command}: a file path is required.`, code: 2 };
  if (!io.fileExists(filePath)) {
    return { stdout: '', stderr: `${command}: file not found: ${filePath}`, code: 2 };
  }

  const args = parseArgs(rest.slice(1));
  const text = io.readText(filePath);

  let result: CommandResult;
  try {
    result = dispatch(command, text, args);
  } catch (err) {
    result = opErrorResult(err);
  }

  if (result.write != null) {
    io.writeTextAtomic(filePath, result.write);
  }
  return result;
}

function dispatch(
  command: string,
  text: string,
  args: ReturnType<typeof parseArgs>,
): CommandResult {
  switch (command) {
    case 'format':
      return cmdFormat(text, args);
    case 'validate':
      return cmdValidate(text, args);
    case 'list':
      return cmdList(text, args);
    case 'add':
      return cmdAdd(text, args);
    case 'set':
      return cmdSet(text, args);
    case 'close':
      return cmdClose(text, args);
    case 'reopen':
      return cmdReopen(text, args);
    case 'rm':
      return cmdRm(text, args);
    default:
      return { stdout: '', stderr: `Unknown command: ${command}`, code: 2 };
  }
}
