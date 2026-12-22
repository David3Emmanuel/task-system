/**
 * Minimal argv parser. Each command declares its options, so a typo, a missing
 * value, or a stray argument is an error instead of being ignored.
 *
 * `--key value` and `--key=value` both set a value option. A flag never consumes
 * the argument after it.
 */

export interface OptionSpec {
  flags?: readonly string[];
  values?: readonly string[];
}

export interface ParsedArgs {
  positionals: string[];
  options: Record<string, string | true>;
}

/** The command was typed incorrectly (exit code 2). */
export class UsageError extends Error {}

export function parseArgs(argv: string[], spec: OptionSpec): ParsedArgs {
  const positionals: string[] = [];
  const options: Record<string, string | true> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const key = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (spec.flags?.includes(key)) {
      if (eq !== -1) throw new UsageError(`--${key} does not take a value.`);
      options[key] = true;
    } else if (spec.values?.includes(key)) {
      const value = eq === -1 ? argv[++i] : arg.slice(eq + 1);
      if (value === undefined || (eq === -1 && value.startsWith('--'))) {
        throw new UsageError(`--${key} needs a value.`);
      }
      options[key] = value;
    } else {
      throw new UsageError(`unknown option: --${key}`);
    }
  }
  return { positionals, options };
}

/** Read a value option, or undefined when absent. */
export function optString(args: ParsedArgs, key: string): string | undefined {
  const v = args.options[key];
  return typeof v === 'string' ? v : undefined;
}

/** Read a flag. */
export function optFlag(args: ParsedArgs, key: string): boolean {
  return args.options[key] === true;
}
