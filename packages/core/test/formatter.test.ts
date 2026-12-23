import { expect, test, describe } from 'vitest';
import { parse, validate } from '../src/index.js';
import { format, rt } from './helpers.js';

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

describe('ordering by urgency', () => {
  test('the due date counts before the start date', () => {
    const src =
      '- [ ] Long haul 🛫 2026-01-02 📅 2026-12-31\n- [ ] Next week 🛫 2026-01-05 📅 2026-01-09\n';
    expect(rt(src).split('\n')[0]).toContain('Next week');
  });

  test('the start date counts when there is no due date', () => {
    expect(rt('- [ ] B 📅 2026-02-02\n- [ ] A 🛫 2026-02-01\n').split('\n')[0]).toContain('A');
  });

  test('a parent counts as its most urgent open subtask, even with its own due date', () => {
    const src = [
      '- [ ] Other 📅 2026-03-05',
      '- [ ] Parent 📅 2026-04-01',
      '\t- [ ] Deep',
      '\t\t- [ ] Urgent 📅 2026-03-01',
    ].join('\n');
    expect(rt(src).split('\n')[0]).toContain('Parent');
  });

  test("a parent's old start date does not outrank its dated subtasks", () => {
    const src = [
      '- [ ] Course 🛫 2025-11-02',
      '\t- [ ] Exam 📅 2026-03-04',
      '- [ ] Today 📅 2026-03-01',
      '- [ ] Started 🛫 2025-11-03',
      '\t- [ ] Undated',
    ].join('\n');
    const roots = rt(src)
      .split('\n')
      .filter((l) => l.startsWith('- '));
    expect(roots.map((l) => l.split(' ')[3])).toEqual(['Started', 'Today', 'Course']);
  });

  test('subtasks are ordered by the same rules', () => {
    expect(rt('- [ ] P\n\t- [ ] Late 📅 2026-02-02\n\t- [ ] Early 📅 2026-02-01\n')).toBe(
      '- [ ] P\n\t- [ ] Early 📅 2026-02-01\n\t- [ ] Late 📅 2026-02-02\n',
    );
  });

  test('equal dates keep their written order', () => {
    const src = '- [ ] Zed 📅 2026-02-01\n- [ ] Abe 📅 2026-02-01\n';
    expect(rt(src)).toBe(src);
  });
});

describe('milestones', () => {
  test('sort by date, after tasks due the same day', () => {
    const src = [
      '- [ ] 🚩 Fly 📅 2026-03-10',
      '- [ ] Thanks 📅 2026-03-20',
      '- [ ] Pack 📅 2026-03-10',
    ].join('\n');
    expect(rt(src)).toBe(
      '- [ ] Pack 📅 2026-03-10\n- [ ] 🚩 Fly 📅 2026-03-10\n- [ ] Thanks 📅 2026-03-20\n',
    );
  });

  test('a parent spanning one stays whole and gains no dates', () => {
    const src =
      [
        '- [ ] Trip',
        '\t- [ ] Book 📅 2026-03-01',
        '\t- [ ] Unpack 🛫 2026-03-20',
        '- [ ] 🚩 Fly 📅 2026-03-10',
      ].join('\n') + '\n';
    expect(rt(src)).toBe(src);

    // Once Book is closed, Trip counts as Unpack and moves below Fly.
    const out = rt(src.replace('[ ] Book', '[x] Book'));
    expect(out.indexOf('Fly')).toBeLessThan(out.indexOf('Trip'));
  });

  test('an undated task sticks to the milestone above it', () => {
    const src = '- [ ] 🚩 Fly 📅 2026-03-10\n- [ ] Souvenirs\n- [ ] Pack 📅 2026-03-01\n';
    expect(rt(src)).toBe('- [ ] Pack 📅 2026-03-01\n- [ ] 🚩 Fly 📅 2026-03-10\n- [ ] Souvenirs\n');
  });
});

describe('unknown lines', () => {
  test('a note indented under a task travels with it', () => {
    const src = '- [ ] Late 📅 2026-02-02\n\ta note\n- [ ] Early 📅 2026-02-01\n';
    expect(rt(src)).toBe('- [ ] Early 📅 2026-02-01\n- [ ] Late 📅 2026-02-02\n\ta note\n');
  });

  test('a top-level line holds its place while tasks sort around it', () => {
    const src = '- [ ] Late 📅 2026-02-02\nprose\n- [ ] Early 📅 2026-02-01\n';
    expect(rt(src)).toBe('- [ ] Early 📅 2026-02-01\nprose\n- [ ] Late 📅 2026-02-02\n');
  });
});

describe('closing on format', () => {
  test('a ticked task gets the date it was processed, once', () => {
    const once = rt('- [x] Done\n', '2026-01-05');
    expect(once).toContain('- [x] Done ✅ 2026-01-05');
    expect(rt(once, '2026-01-09')).toBe(once);
  });

  test('an archived subtask moves back under its archived parent', () => {
    const src =
      '## Archive\n\n- [x] C ✅ 2026-01-01 [parent:: p1]\n- [x] P ✅ 2026-01-02 [id:: p1]\n';
    expect(rt(src)).toBe(
      '## Archive\n\n- [x] P ✅ 2026-01-02 [id:: p1]\n\t- [x] C ✅ 2026-01-01\n',
    );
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
    '# Title\n\n- [ ] 🚩 M1 📅 2026-08-10\n- [ ] After 🛫 2026-08-11 📅 2026-08-12\n',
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

describe('formatting only moves tasks', () => {
  // Small deterministic generator, so a failure is reproducible.
  const random = (seed: number) => () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const make = (seed: number): string => {
    const next = random(seed);
    const pick = <T>(xs: T[]): T => xs[Math.floor(next() * xs.length)]!;
    const lines: string[] = [];
    let depth = 0;
    for (let i = 0; i < 12; i++) {
      depth = Math.min(Math.floor(next() * 3), depth + 1);
      const day = () => `2026-01-${String(1 + Math.floor(next() * 28)).padStart(2, '0')}`;
      const flag = depth === 0 && next() < 0.15;
      const date = flag ? ` 📅 ${day()}` : pick(['', '', ` 📅 ${day()}`, ` 🛫 ${day()}`]);
      const text = next() < 0.1 ? `note ${i}` : `- [ ] ${flag ? '🚩 ' : ''}T${i}${date}`;
      lines.push('\t'.repeat(depth) + text);
    }
    return lines.join('\n') + '\n';
  };

  test('for 300 generated notes: same lines, stable, and unaffected by the date', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const src = make(seed);
      const once = rt(src);
      const bare = (s: string) =>
        s
          .trim()
          .split('\n')
          .map((l) => l.trim())
          .sort();
      expect(bare(once), src).toEqual(bare(src));
      expect(rt(once), src).toBe(once);
      expect(rt(src, '2030-01-01'), src).toBe(once);
    }
  });
});

describe('validation', () => {
  test('flags start after due', () => {
    const issues = validate(parse('- [ ] Bad 🛫 2026-08-10 📅 2026-08-01\n'));
    expect(issues.some((i) => i.code === 'START_AFTER_DUE')).toBe(true);
  });

  test('clean document has no errors', () => {
    const src = ['- [ ] 🚩 M 📅 2026-08-10', '- [ ] Fine 📅 2026-08-05'].join('\n');
    const issues = validate(parse(src));
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
  });

  test('formatter output validates clean for a valid input', () => {
    const src = [
      '- [ ] 🚩 M 📅 2026-08-10',
      '- [ ] Fine 📅 2026-08-05',
      '- [ ] Later 🛫 2026-08-12',
    ].join('\n');
    const issues = validate(parse(format(parse(src))));
    expect(issues.filter((i) => i.severity === 'error')).toEqual([]);
  });
});
