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
    expect(issues[0]).toMatchObject({ code: 'PARENT_DATE_HINT', severity: 'info', line: 2 });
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

  test('format --order previews placement by inferred dates without writing', () => {
    io.files.set(
      FILE,
      [
        '# T',
        '',
        '- [ ] 🏁 E1 📅 2026-12-07',
        '',
        '- [ ] Parent 🛫 2026-11-30',
        '  - [ ] Child 📅 2026-12-06',
        '',
        '- [ ] 🏁 E2 📅 2026-12-21',
        '',
      ].join('\n'),
    );
    const before = io.files.get(FILE);

    const r = run(['format', FILE, '--order'], io);
    expect(r.code).toBe(0);
    expect(r.write ?? null).toBeNull();
    expect(io.files.get(FILE)).toBe(before);
    expect(r.stdout.indexOf('Parent')).toBeLessThan(r.stdout.indexOf('🏁 E1'));
    expect(r.stdout).toMatch(/^- \[ \] Parent 🛫 2026-11-30$/m);
  });

  test('format --order --json returns text, issues, and applied', () => {
    io.files.set(FILE, '# T\n\n- [ ] Parent 🛫 2026-11-30\n  - [ ] Child 📅 2026-12-07\n');
    const env = JSON.parse(run(['format', FILE, '--order', '--json'], io).stdout);
    expect(env.text).toContain('Parent');
    expect(Array.isArray(env.issues)).toBe(true);
    expect(env.applied).toHaveLength(1);
  });

  test('format --order --write persists the inferred placement', () => {
    io.files.set(
      FILE,
      [
        '# T',
        '',
        '- [ ] Parent 📅 2026-03-20',
        '  - [ ] Child 🛫 2026-03-12',
        '',
        '- [ ] 🏁 E1 📅 2026-03-05',
        '',
        '- [ ] 🏁 E2 📅 2026-03-10',
        '',
      ].join('\n'),
    );

    const r = run(['format', FILE, '--order', '--write'], io);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');

    const written = io.files.get(FILE)!;
    expect(written.indexOf('Parent')).toBeGreaterThan(written.indexOf('🏁 E1'));
    expect(written.indexOf('Parent')).toBeGreaterThan(written.indexOf('🏁 E2'));
    // Dates are not invented: the parent still has only its written due date.
    expect(written).toMatch(/^- \[ \] Parent 📅 2026-03-20$/m);

    // The preview is a fixed point: plain --check accepts what --write wrote.
    expect(run(['format', FILE, '--check'], io).code).toBe(0);

    // Second run is a no-op, so the file is left alone.
    const again = run(['format', FILE, '--order', '--write'], io);
    expect(again.code).toBe(0);
    expect(again.write ?? null).toBeNull();
    expect(io.files.get(FILE)).toBe(written);
  });

  test('format --order --write --json reports the envelope and writes', () => {
    io.files.set(FILE, '# T\n\n- [ ] Parent 🛫 2026-11-30\n  - [ ] Child 📅 2026-12-07\n');
    const r = run(['format', FILE, '--order', '--write', '--json'], io);
    expect(r.code).toBe(0);
    const env = JSON.parse(r.stdout);
    expect(env.text).toBe(io.files.get(FILE));
    expect(env.applied).toHaveLength(1);
  });

  test('format --order still rejects --check and --ast', () => {
    expect(run(['format', FILE, '--order', '--check'], io).code).toBe(2);
    expect(run(['format', FILE, '--order', '--ast'], io).code).toBe(2);
  });

  test('help lists the consolidated surface', () => {
    const help = run(['help'], io).stdout;
    expect(help).toContain('close');
    expect(help).toContain('reopen');
    expect(help).toContain('--status');
    expect(help).not.toContain('infer-dates');
    expect(help).not.toContain('--parent-line');
  });

  test('@line uses the 1-based number that list prints', () => {
    // `list` prints Alpha at line 3 (1-based: title=1, blank=2, Alpha=3).
    const listed = run(['list', FILE, '--json'], io);
    const alpha = JSON.parse(listed.stdout).find((r: { text: string }) => r.text === 'Alpha');
    const oneBased = alpha.line + 1;
    run(['set', FILE, `@${oneBased}`, '--text', 'Renamed'], io);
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

  test('close requires exactly one of --done and --cancel', () => {
    expect(run(['close', FILE, 'Alpha'], io).code).toBe(2);
    expect(run(['close', FILE, 'Alpha', '--done', '2026-08-09', '--cancel'], io).code).toBe(2);
  });

  test('close --done moves the task to the archive', () => {
    const missing = run(['close', FILE, 'Alpha'], io);
    expect(missing.code).toBe(2);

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
    expect(io.files.get(FILE)).toContain('- [ ] 🏁 Launch 📅 2026-09-01');
  });

  test('rm removes a milestone', () => {
    io.files.set(FILE, '- [ ] 🏁 Launch 📅 2026-09-01\n- [ ] Alpha\n');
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
