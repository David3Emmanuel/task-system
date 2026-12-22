import { expect, test, describe } from 'vitest';
import { parse, format, validate } from '../src/index.js';

const rt = (s: string) => format(parse(s));

describe('canonical field order and spacing', () => {
  test('reorders fields to text, start, due, done, created, props', () => {
    const out = rt('- [ ] Ship [id:: abc] ➕ 2026-07-01 📅 2026-08-10 🛫 2026-08-01\n');
    expect(out).toBe('- [ ] Ship 🛫 2026-08-01 📅 2026-08-10 ➕ 2026-07-01 [id:: abc]\n');
  });

  test('normalizes indentation to one tab per level', () => {
    const out = rt('- [ ] Parent\n  - [ ] Child\n');
    expect(out).toBe('- [ ] Parent\n\t- [ ] Child\n');
  });
});

describe('ordering: undated tasks ride with the dated task above them', () => {
  test('dated tasks sort by date; followers move with their anchor', () => {
    const src = [
      '- [ ] Lead undated',
      '- [ ] D late 📅 2026-12-01',
      '- [ ] U1 (undated)',
      '- [ ] D early 📅 2026-10-01',
      '- [ ] U2 (undated)',
      '- [ ] D mid 📅 2026-11-01',
    ].join('\n');
    expect(rt(src)).toBe(
      [
        '- [ ] Lead undated',
        '- [ ] D early 📅 2026-10-01',
        '- [ ] U2 (undated)',
        '- [ ] D mid 📅 2026-11-01',
        '- [ ] D late 📅 2026-12-01',
        '- [ ] U1 (undated)',
        '',
      ].join('\n'),
    );
  });

  test('an undated task added at the top stays at the top', () => {
    const out = rt('- [ ] Just added\n- [ ] Dated 📅 2026-10-01\n');
    expect(out).toBe('- [ ] Just added\n- [ ] Dated 📅 2026-10-01\n');
  });
});

describe('event placement (minimal movement, clamp toward own dates)', () => {
  test('a due date before the first event pulls the task in front of it', () => {
    const src = [
      '- [ ] 🏁 E1 📅 2026-03-01',
      '- [ ] Due Jan 📅 2026-01-15',
      '- [ ] 🏁 E2 📅 2026-09-01',
    ].join('\n');
    expect(rt(src)).toBe(
      [
        '- [ ] Due Jan 📅 2026-01-15',
        '',
        '- [ ] 🏁 E1 📅 2026-03-01',
        '',
        '- [ ] 🏁 E2 📅 2026-09-01',
        '',
      ].join('\n'),
    );
  });

  test('a start date after an event pushes the task behind it', () => {
    const src = [
      '- [ ] 🏁 E1 📅 2026-03-01',
      '- [ ] Start Jun 🛫 2026-06-15',
      '- [ ] 🏁 E2 📅 2026-09-01',
    ].join('\n');
    const out = rt(src);
    expect(out.indexOf('Start Jun')).toBeGreaterThan(out.indexOf('🏁 E1'));
    expect(out.indexOf('Start Jun')).toBeLessThan(out.indexOf('🏁 E2'));
  });

  test('a task already on the legal side does not move (due after the last event)', () => {
    const src = [
      '- [ ] 🏁 E1 📅 2026-03-01',
      '- [ ] Due Dec 📅 2026-12-15',
      '- [ ] 🏁 E2 📅 2026-09-01',
    ].join('\n');
    const out = rt(src);
    expect(out.indexOf('Due Dec')).toBeGreaterThan(out.indexOf('🏁 E1'));
    expect(out.indexOf('Due Dec')).toBeLessThan(out.indexOf('🏁 E2'));
  });
});

describe('undated parents split at events; dated parents never split', () => {
  test('an undated parent whose children span an event splits', () => {
    const src = [
      '- [ ] 🏁 E1 📅 2026-03-01',
      '- [ ] P',
      '  - [ ] A 📅 2026-02-01',
      '  - [ ] B 📅 2026-06-01',
      '- [ ] 🏁 E2 📅 2026-09-01',
    ].join('\n');
    expect(rt(src)).toBe(
      [
        '- [ ] P (part 1) 📅 2026-02-28',
        '\t- [ ] A 📅 2026-02-01',
        '',
        '- [ ] 🏁 E1 📅 2026-03-01',
        '',
        '- [ ] P (part 2) 🛫 2026-03-02 📅 2026-08-31',
        '\t- [ ] B 📅 2026-06-01',
        '',
        '- [ ] 🏁 E2 📅 2026-09-01',
        '',
      ].join('\n'),
    );
  });

  test('a dated parent keeps its children even when a child disagrees', () => {
    const src = [
      '- [ ] 🏁 E1 📅 2026-03-01',
      '- [ ] Dated parent 📅 2026-06-01',
      '  - [ ] Late child 📅 2026-12-01',
      '- [ ] 🏁 E2 📅 2026-09-01',
    ].join('\n');
    const out = rt(src);
    expect(out).not.toContain('(part');
    expect(out.indexOf('Late child')).toBeLessThan(out.indexOf('🏁 E2'));
  });
});

describe('cancelled tasks', () => {
  test('a cancelled timeline task auto-archives as [-]', () => {
    const out = rt('- [-] Drop legacy importer 📅 2026-08-10\n- [ ] Keep this\n');
    expect(out).toContain('## Archive');
    expect(out).toContain('- [-] Drop legacy importer 📅 2026-08-10');
    const timeline = out.slice(0, out.indexOf('## Archive'));
    expect(timeline).toContain('Keep this');
    expect(timeline).not.toContain('Drop legacy importer');
  });

  test('cancelled lines keep canonical field order', () => {
    const out = rt('- [-] Drop [id:: abc] 📅 2026-08-10 🛫 2026-08-01\n');
    expect(out).toContain('- [-] Drop 🛫 2026-08-01 📅 2026-08-10 [id:: abc]');
  });

  test('format is idempotent for cancelled tasks', () => {
    const once = rt('- [-] Dropped\n');
    expect(rt(once)).toBe(once);
  });
});

describe('idempotence', () => {
  const samples = [
    '- [ ] A 📅 2026-08-10\n- [ ] B 🛫 2026-08-02\n',
    '# Title\n\n- [ ] 🏁 M1 📅 2026-08-10\n- [ ] After 🛫 2026-08-11 📅 2026-08-12\n',
    '- [ ] Parent\n  - [ ] Child 2\n  - [ ] Child 1\n',
    '---\ntags: [x]\n---\n# T\n\n- [ ] A\n\n## Archive\n\n- [x] Old ✅ 2026-07-01\n',
    '- [-] Dropped 📅 2026-08-10\n- [ ] A\n',
  ];
  for (const [i, s] of samples.entries()) {
    test(`format is idempotent (sample ${i})`, () => {
      const once = format(parse(s));
      const twice = format(parse(once));
      expect(twice).toBe(once);
    });
  }
});

describe('confluence: canonical form is independent of input order', () => {
  test('sibling order does not matter', () => {
    const a = rt('- [ ] Beta 📅 2026-08-05\n- [ ] Alpha 📅 2026-08-03\n');
    const b = rt('- [ ] Alpha 📅 2026-08-03\n- [ ] Beta 📅 2026-08-05\n');
    expect(a).toBe(b);
  });

  test('event order does not matter', () => {
    const a = rt('- [ ] 🏁 Later 📅 2026-09-01\n- [ ] 🏁 Earlier 📅 2026-08-01\n');
    const b = rt('- [ ] 🏁 Earlier 📅 2026-08-01\n- [ ] 🏁 Later 📅 2026-09-01\n');
    expect(a).toBe(b);
    expect(a.indexOf('Earlier')).toBeLessThan(a.indexOf('Later'));
  });
});

describe('section placement', () => {
  test('a task lands in the section its dates select', () => {
    const src = [
      '- [ ] 🏁 Sprint 1 📅 2026-08-10',
      '- [ ] 🏁 Sprint 2 📅 2026-08-20',
      '- [ ] Do later 🛫 2026-08-15 📅 2026-08-18',
      '- [ ] Do first 📅 2026-08-05',
    ].join('\n');
    const out = format(parse(src));
    const lines = out
      .trim()
      .split('\n')
      .filter((l) => l.trim() !== '');
    // Expect: Do first, Sprint 1, Do later, Sprint 2
    expect(lines[0]).toContain('Do first');
    expect(lines[1]).toContain('Sprint 1');
    expect(lines[2]).toContain('Do later');
    expect(lines[3]).toContain('Sprint 2');
  });

  test('boundary date binds a task to the section after the event', () => {
    const src = ['- [ ] 🏁 M 📅 2026-08-10', '- [ ] On the day 🛫 2026-08-10 📅 2026-08-10'].join(
      '\n',
    );
    const out = format(parse(src));
    const lines = out
      .trim()
      .split('\n')
      .filter((l) => l.trim() !== '');
    expect(lines[0]).toContain('M');
    expect(lines[1]).toContain('On the day');
  });
});

describe('validation', () => {
  test('flags start after due', () => {
    const issues = validate(parse('- [ ] Bad 🛫 2026-08-10 📅 2026-08-01\n'));
    expect(issues.some((i) => i.code === 'START_AFTER_DUE')).toBe(true);
  });

  test('clean document has no errors', () => {
    const src = ['- [ ] 🏁 M 📅 2026-08-10', '- [ ] Fine 📅 2026-08-05'].join('\n');
    const issues = validate(parse(src));
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
  });

  test('formatter output validates clean for a valid input', () => {
    const src = [
      '- [ ] 🏁 M 📅 2026-08-10',
      '- [ ] Fine 📅 2026-08-05',
      '- [ ] Later 🛫 2026-08-12',
    ].join('\n');
    const issues = validate(parse(format(parse(src))));
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
  });
});
