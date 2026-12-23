import { expect, test, describe, beforeEach } from 'vitest';
import { run, type Io } from '../src/run.js';

/** In-memory filesystem so the CLI runs without touching disk. */
class MemoryIo implements Io {
  files = new Map<string, string>();
  constructor(seed: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(seed)) this.files.set(k, v);
  }
  readText(path: string): string {
    const v = this.files.get(path);
    if (v === undefined) throw new Error(`no such file: ${path}`);
    return v;
  }
  writeTextAtomic(path: string, text: string): void {
    this.files.set(path, text);
  }
  fileExists(path: string): boolean {
    return this.files.has(path);
  }
  today(): string {
    return '2026-12-23';
  }
}

const FILE = 'tasks.md';
let io: MemoryIo;
beforeEach(() => {
  io = new MemoryIo({ [FILE]: '# T\n\n- [ ] Alpha 📅 2026-08-10\n- [ ] Beta\n' });
});

describe('read commands', () => {
  test('init prints an empty document without touching disk', () => {
    const r = run(['init'], io);
    expect(r.code).toBe(0);
    expect(r.write ?? null).toBeNull();
  });

  test('format --ast dumps the AST', () => {
    const r = run(['format', FILE, '--ast'], io);
    expect(r.code).toBe(0);
    const doc = JSON.parse(r.stdout);
    expect(doc.title).toBe('T');
    expect(doc.timeline.length).toBe(2);
  });

  test('format rejects two modes at once', () => {
    const r = run(['format', FILE, '--write', '--check'], io);
    expect(r.code).toBe(2);
  });

  test('validate exits 0 on a clean file', () => {
    expect(run(['validate', FILE], io).code).toBe(0);
  });

  test('validate exits 1 on a blocking error', () => {
    io.files.set(FILE, '- [ ] Bad 🛫 2026-08-10 📅 2026-08-01\n');
    const r = run(['validate', FILE], io);
    expect(r.code).toBe(1);
    expect(r.stdout).toContain('START_AFTER_DUE');
  });

  test('validate --hints reports the implied parent date', () => {
    io.files.set(FILE, '# T\n\n- [ ] Parent 🛫 2026-11-30\n  - [ ] Child 📅 2026-12-07\n');
    const r = run(['validate', FILE, '--hints'], io);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('PARENT_DATE_HINT');
    expect(r.stdout).toContain('2026-12-07');

    const issues = JSON.parse(run(['validate', FILE, '--hints', '--json'], io).stdout);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: 'PARENT_DATE_HINT', severity: 'info', line: 3 });
  });

  test('validate --hints keeps the blocking exit code', () => {
    io.files.set(FILE, '- [ ] Bad 🛫 2026-08-10 📅 2026-08-01\n');
    expect(run(['validate', FILE, '--hints'], io).code).toBe(1);
  });

  test('format --check flags a non-canonical file', () => {
    io.files.set(FILE, '- [ ]   Messy    📅 2026-08-10\n');
    const r = run(['format', FILE, '--check'], io);
    expect(r.code).toBe(1);
  });

  test('format --write rewrites the file atomically', () => {
    io.files.set(FILE, '- [ ] X 📅 2026-08-10 🛫 2026-08-01\n');
    const r = run(['format', FILE, '--write'], io);
    expect(r.code).toBe(0);
    expect(io.files.get(FILE)).toBe('- [ ] X 🛫 2026-08-01 📅 2026-08-10\n');
  });

  test('list --status filters', () => {
    io.files.set(
      FILE,
      '# T\n\n- [ ] Open\n\n## Archive\n\n- [x] Done ✅ 2026-08-01\n- [-] Dropped\n',
    );

    const all = run(['list', FILE], io);
    expect(all.stdout).toContain('[-] Dropped');

    const cancelled = JSON.parse(run(['list', FILE, '--status', 'cancelled', '--json'], io).stdout);
    expect(cancelled).toHaveLength(1);
    expect(cancelled[0]).toMatchObject({ text: 'Dropped', checked: true, cancelled: true });

    const done = JSON.parse(run(['list', FILE, '--status', 'done', '--json'], io).stdout);
    expect(done.map((r: { text: string }) => r.text)).toEqual(['Done', 'Dropped']);

    const open = JSON.parse(run(['list', FILE, '--status', 'open', '--json'], io).stdout);
    expect(open.map((r: { text: string }) => r.text)).toEqual(['Open']);
  });

  test('list rejects an unknown status', () => {
    expect(run(['list', FILE, '--status', 'archived'], io).code).toBe(2);
  });

  test('help lists the consolidated surface', () => {
    const help = run(['help'], io).stdout;
    expect(help).toContain('close');
    expect(help).toContain('reopen');
    expect(help).toContain('--status');
    expect(help).not.toContain('infer-dates');
    expect(help).not.toContain('--parent-line');
  });

  test('@line uses the number that list prints, in text and JSON', () => {
    // `list` prints Alpha at line 3 (1-based: title=1, blank=2, Alpha=3).
    const listed = run(['list', FILE, '--json'], io);
    const alpha = JSON.parse(listed.stdout).find((r: { text: string }) => r.text === 'Alpha');
    expect(alpha.line).toBe(3);
    run(['set', FILE, `@${alpha.line}`, '--text', 'Renamed'], io);
    expect(io.files.get(FILE)).toContain('- [ ] Renamed');
    expect(io.files.get(FILE)).not.toContain('Alpha');
  });

  test('#id locates by tool property', () => {
    io.files.set(FILE, '- [ ] Alpha [id:: a1] 📅 2026-08-10\n');
    const r = run(['set', FILE, '#a1', '--text', 'Renamed'], io);
    expect(r.code).toBe(0);
    expect(io.files.get(FILE)).toContain('- [ ] Renamed');
  });
});

describe('mutating commands persist canonical text', () => {
  test('add appends a task and writes back', () => {
    const r = run(['add', FILE, 'Gamma', '--due', '2026-08-20'], io);
    expect(r.code).toBe(0);
    expect(io.files.get(FILE)).toContain('- [ ] Gamma 📅 2026-08-20');
  });

  test('add --parent nests a task under a matched parent', () => {
    const r = run(['add', FILE, 'Subtask', '--parent', 'Alpha'], io);
    expect(r.code).toBe(0);
    expect(io.files.get(FILE)).toContain('\t- [ ] Subtask'); // indented => nested
  });

  test('add --parent @line nests a task under the task at that line', () => {
    // list prints Alpha at line 3 (1-based) for the seeded file.
    const r = run(['add', FILE, 'Subtask', '--parent', '@3'], io);
    expect(r.code).toBe(0);
    expect(io.files.get(FILE)).toContain('\t- [ ] Subtask');
  });

  test('add --parent rejects a malformed line locator', () => {
    const r = run(['add', FILE, 'Subtask', '--parent', '@abc'], io);
    expect(r.code).toBe(2);
    expect(io.files.get(FILE)).not.toContain('Subtask');
  });

  test('set clears a date with an empty value', () => {
    run(['set', FILE, 'Alpha', '--due', ''], io);
    expect(io.files.get(FILE)).toContain('- [ ] Alpha\n');
  });

  test('close --cancel requires a locator and archives the task as [-]', () => {
    const missing = run(['close', FILE], io);
    expect(missing.code).toBe(2);
    expect(io.files.get(FILE)).not.toContain('[-]');

    const r = run(['close', FILE, 'Alpha', '--cancel'], io);
    expect(r.code).toBe(0);
    const out = io.files.get(FILE)!;
    expect(out).toContain('## Archive');
    expect(out).toContain('- [-] Alpha 📅 2026-08-10');
    expect(out).not.toContain('✅');
  });

  test('close --cancel then reopen restores an open task', () => {
    const r = run(['close', FILE, 'Beta', '--cancel'], io);
    expect(r.code).toBe(0);
    const back = run(['reopen', FILE, 'Beta'], io);
    expect(back.code).toBe(0);
    expect(io.files.get(FILE)).toContain('- [ ] Beta');
    expect(io.files.get(FILE)).not.toContain('[-] Beta');
  });

  test('close refuses --done together with --cancel', () => {
    expect(run(['close', FILE, 'Alpha', '--done', '2026-08-09', '--cancel'], io).code).toBe(2);
  });

  test('close uses today when --done is left out', () => {
    expect(run(['close', FILE, 'Alpha'], io).code).toBe(0);
    expect(io.files.get(FILE)).toContain('- [x] Alpha 📅 2026-08-10 ✅ 2026-12-23');
  });

  test('close --done moves the task to the archive', () => {
    const r = run(['close', FILE, 'Alpha', '--done', '2026-08-09'], io);
    expect(r.code).toBe(0);
    const out = io.files.get(FILE)!;
    expect(out).toContain('## Archive');
    expect(out).toContain('- [x] Alpha');
    expect(out).toContain('✅ 2026-08-09');
  });

  test('close then reopen restores the original file (dated tasks)', () => {
    io.files.set(FILE, '# T\n\n- [ ] Alpha 📅 2026-08-10\n- [ ] Beta 📅 2026-08-20\n');
    const original = io.files.get(FILE)!;
    run(['close', FILE, 'Alpha', '--done', '2026-08-09'], io);
    run(['reopen', FILE, 'Alpha'], io);
    expect(io.files.get(FILE)).toBe(original);
  });

  test('rm refuses a parent with children unless --recursive', () => {
    io.files.set(FILE, '- [ ] Parent\n  - [ ] Child\n');
    const refused = run(['rm', FILE, '@1'], io);
    expect(refused.code).toBe(1);
    const forced = run(['rm', FILE, '@1', '--recursive'], io);
    expect(forced.code).toBe(0);
    expect(io.files.get(FILE)).toBe('');
  });

  test('add --event inserts a milestone', () => {
    const r = run(['add', FILE, 'Launch', '--due', '2026-09-01', '--event'], io);
    expect(r.code).toBe(0);
    expect(io.files.get(FILE)).toContain('- [ ] 🚩 Launch 📅 2026-09-01');
  });

  test('rm removes a milestone', () => {
    io.files.set(FILE, '- [ ] 🚩 Launch 📅 2026-09-01\n- [ ] Alpha\n');
    const r = run(['rm', FILE, '@1'], io);
    expect(r.code).toBe(0);
    expect(io.files.get(FILE)).not.toContain('Launch');
  });

  test('--json envelopes new text and issues', () => {
    const r = run(['add', FILE, 'Gamma', '--json'], io);
    const env = JSON.parse(r.stdout);
    expect(typeof env.text).toBe('string');
    expect(Array.isArray(env.issues)).toBe(true);
  });
});

describe('errors', () => {
  test('unknown command is a usage error', () => {
    expect(run(['frobnicate'], io).code).toBe(2);
  });

  test('a removed command is now unknown', () => {
    expect(run(['infer-dates', FILE], io).code).toBe(2);
  });

  test('missing file is a hard error', () => {
    expect(run(['validate', 'nope.md'], io).code).toBe(2);
  });

  test('reopening a missing task is a soft error', () => {
    const r = run(['reopen', FILE, 'ghost'], io);
    expect(r.code).toBe(1);
  });
});

describe('mistakes are refused, and change nothing', () => {
  const refused = (argv: string[], code: number, message: string) => {
    const before = io.files.get(FILE);
    const r = run(argv, io);
    expect(r.code).toBe(code);
    expect(r.stderr).toContain(message);
    expect(io.files.get(FILE)).toBe(before);
  };

  test('text matching several tasks lists them', () => {
    io.files.set(FILE, '- [ ] P\n\t- [ ] child one\n\t- [ ] child two\n');
    refused(['set', FILE, 'child', '--due', '2026-01-02'], 1, '@3\tchild two');
  });

  test('dates that do not exist', () => {
    refused(['set', FILE, 'Alpha', '--due', '2026-13-45'], 2, '2026-13-45');
    refused(['add', FILE, 'X', '--start', 'tomorrow'], 2, 'tomorrow');
    refused(['close', FILE, 'Alpha', '--done', 'nope'], 2, 'nope');
  });

  test('unknown options, missing values, and stray arguments', () => {
    refused(['list', FILE, '--bogus'], 2, '--bogus');
    refused(['format', FILE, '--order'], 2, '--order');
    refused(['set', FILE, 'Alpha', '--due'], 2, 'needs a value');
    refused(['set', FILE, 'Al', 'pha', '--due', '2026-01-02'], 2, 'pha');
  });

  test('a flag does not swallow the locator after it', () => {
    expect(run(['close', FILE, '--cancel', 'Alpha'], io).code).toBe(0);
    expect(io.files.get(FILE)).toContain('- [-] Alpha');
  });

  test('--help works after any command', () => {
    expect(run(['set', '--help'], io)).toMatchObject({ code: 0 });
  });
});

describe('repeating tasks ticked by hand', () => {
  test('saving another task reports a series that ended or was left alone', () => {
    io.files.set(
      FILE,
      '- [ ] Alpha\n- [x] Mow 🔁 daily 📅 2026-01-01 ✅ 2026-01-01\n- [x] Mass 🔁 every Sunday\n',
    );
    const r = run(['set', FILE, 'Alpha', '--text', 'Beta'], io);
    expect(r.stderr).toContain('REPEAT_ENDED');
    expect(r.stderr).toContain('UNREADABLE_REPEAT');
  });
});

describe('migrate', () => {
  const old = [
    '- [ ] 🏁 Fly 📅 2026-03-10',
    '- [ ] 🏁 Keep going 📅 2026-03-11',
    '- [ ] Bin me 🏁 delete',
    '- [ ] Keep me 🏁 keep 📅 2026-03-12',
    'Prose with a 🏁 in it',
    '',
  ].join('\n');

  test('previews without writing', () => {
    io.files.set(FILE, old);
    const r = run(['migrate', FILE], io);
    expect(r.stdout).toContain('2 line(s) would change');
    expect(io.files.get(FILE)).toBe(old);
  });

  test('--write converts milestones and nothing else', () => {
    io.files.set(FILE, old);
    run(['migrate', FILE, '--write'], io);
    expect(io.files.get(FILE)).toBe(old.replace('🏁 Fly', '🚩 Fly').replace('🏁 Keep', '🚩 Keep'));
    expect(run(['migrate', FILE], io).stdout).toContain('No old milestones');
  });
});

describe('list shows and filters by dates', () => {
  beforeEach(() => {
    io.files.set(
      FILE,
      [
        '- [ ] Late 🛫 2026-12-01 📅 2026-12-22 [id:: a1]',
        '- [ ] Today 📅 2026-12-23',
        '- [ ] Soon 📅 2026-12-30',
        '- [ ] Undated',
        '',
        '## Archive',
        '',
        '- [x] Old 📅 2026-12-01 ✅ 2026-12-02',
      ].join('\n'),
    );
  });
  const texts = (...args: string[]) =>
    JSON.parse(run(['list', FILE, '--json', ...args], io).stdout).map(
      (r: { text: string }) => r.text,
    );

  test('dates appear in text and JSON', () => {
    const lines = run(['list', FILE], io).stdout.split('\n');
    expect(lines[0]).toBe('1\t[ ] Late 🛫 2026-12-01 📅 2026-12-22');
    const rows = JSON.parse(run(['list', FILE, '--json'], io).stdout);
    expect(rows[0]).toMatchObject({ line: 1, start: '2026-12-01', due: '2026-12-22' });
  });

  test('--overdue means open and due before today', () => {
    expect(texts('--overdue')).toEqual(['Late']);
    expect(run(['list', FILE, '--overdue', '--status', 'done'], io).code).toBe(2);
  });

  test('--due-before excludes the day itself, and open is only the default', () => {
    expect(texts('--due-before', '2026-12-30')).toEqual(['Late', 'Today']);
    expect(texts('--due-before', '2026-12-30', '--status', 'done')).toEqual(['Old']);
    expect(run(['list', FILE, '--due-before', 'soon'], io).code).toBe(2);
  });
});

describe('changing commands print only what changed', () => {
  test('old and new lines, with their line numbers', () => {
    expect(run(['set', FILE, 'Alpha', '--due', '2026-08-11'], io).stdout).toBe(
      '- @3\t- [ ] Alpha 📅 2026-08-10\n+ @3\t- [ ] Alpha 📅 2026-08-11',
    );
  });

  test('identical lines are counted, not merged', () => {
    io.files.set(FILE, '- [ ] Same\n- [ ] Same\n');
    expect(run(['rm', FILE, '@1'], io).stdout).toMatch(/^- @\d\t- \[ \] Same$/);
  });

  test('tidying the rest of the note is mentioned', () => {
    io.files.set(FILE, '- [ ] B 📅 2026-02-02\n- [ ] A 📅 2026-02-01\n');
    expect(run(['set', FILE, 'A', '--text', 'C'], io).stdout).toContain('standard form');
  });

  test('--dry-run shows the same change and saves nothing', () => {
    const before = io.files.get(FILE)!;
    for (const argv of [
      ['add', FILE, 'New'],
      ['set', FILE, 'Alpha', '--text', 'X'],
      ['close', FILE, 'Alpha'],
      ['rm', FILE, 'Alpha'],
    ]) {
      const dry = run([...argv, '--dry-run'], io);
      expect(io.files.get(FILE)).toBe(before);
      expect(dry.write).toBeNull();
      expect(dry.stdout).toBe(`Dry run, nothing saved:\n${run(argv, io).stdout}`);
      io.files.set(FILE, before);
    }
  });
});
