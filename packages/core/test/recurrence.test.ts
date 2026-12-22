import { expect, test, describe } from 'vitest';
import {
  parseRecurrence,
  nextDate,
  hasRecurrence,
  complete,
  parse,
  seededRng,
  unarchive,
} from '../src/index.js';
import { rt } from './helpers.js';

describe('parseRecurrence', () => {
  const cases: [string, { count: number; unit: string }][] = [
    ['standup 🔁 daily', { count: 1, unit: 'day' }],
    ['x 🔁 every day', { count: 1, unit: 'day' }],
    ['x 🔁 every 2 days', { count: 2, unit: 'day' }],
    ['x 🔁 weekly', { count: 1, unit: 'week' }],
    ['x 🔁 every week', { count: 1, unit: 'week' }],
    ['x 🔁 biweekly', { count: 2, unit: 'week' }],
    ['x 🔁 every 3 weeks', { count: 3, unit: 'week' }],
    ['x 🔁 monthly', { count: 1, unit: 'month' }],
    ['x 🔁 every month', { count: 1, unit: 'month' }],
    ['x 🔁 every 2 months', { count: 2, unit: 'month' }],
    ['x 🔁 yearly', { count: 1, unit: 'year' }],
    ['x 🔁 every year', { count: 1, unit: 'year' }],
    ['x 🔁 EVERY WEEK', { count: 1, unit: 'week' }],
  ];
  for (const [text, expected] of cases) {
    test(`parses: ${text}`, () => {
      expect(parseRecurrence(text)).toEqual(expected);
    });
  }

  test('returns null when there is no recurrence', () => {
    expect(parseRecurrence('just a task')).toBeNull();
    expect(hasRecurrence('just a task')).toBe(false);
  });
});

describe('unreadable rules', () => {
  for (const rule of [
    'every weekday',
    'every Sunday',
    'every week on Sunday',
    'every 0 days',
    'every week when done',
    'often',
  ]) {
    test(`"${rule}" is never read as a nearby rule`, () => {
      expect(parseRecurrence(`x 🔁 ${rule}`)).toBeNull();
      expect(hasRecurrence(`x 🔁 ${rule}`)).toBe(true);
    });
  }

  test('a rule ends at a tag or another emoji field', () => {
    expect(parseRecurrence('x 🔁 every week #home')).toEqual({ count: 1, unit: 'week' });
    expect(parseRecurrence('x 🔁 daily 🏁 delete')).toEqual({ count: 1, unit: 'day' });
  });
});

describe('nextDate', () => {
  test('daily adds a day', () => {
    expect(nextDate('2026-09-01', { count: 1, unit: 'day' })).toBe('2026-09-02');
    expect(nextDate('2026-12-31', { count: 1, unit: 'day' })).toBe('2027-01-01');
  });

  test('weekly adds 7 days', () => {
    expect(nextDate('2026-09-01', { count: 1, unit: 'week' })).toBe('2026-09-08');
    expect(nextDate('2026-09-01', { count: 2, unit: 'week' })).toBe('2026-09-15');
  });

  test('monthly clamps to the month length', () => {
    expect(nextDate('2026-01-31', { count: 1, unit: 'month' })).toBe('2026-02-28');
    expect(nextDate('2024-01-31', { count: 1, unit: 'month' })).toBe('2024-02-29'); // leap year
    expect(nextDate('2026-01-31', { count: 2, unit: 'month' })).toBe('2026-03-31');
  });

  test('yearly rolls the year', () => {
    expect(nextDate('2026-09-01', { count: 1, unit: 'year' })).toBe('2027-09-01');
    expect(nextDate('2024-02-29', { count: 1, unit: 'year' })).toBe('2025-02-28');
  });
});

describe('completing a recurring task rolls it forward', () => {
  test('archives the done occurrence and creates the next open one', () => {
    const doc = parse('- [ ] Mow lawn 🔁 every week 📅 2026-09-01\n');
    const out = complete(doc, { match: 'Mow' }, { done: '2026-09-01', rng: seededRng(1) });

    // Next open occurrence stays in the timeline, date advanced.
    const next = out.timeline[0];
    expect(next && next.kind === 'task' ? next.text : '').toBe('Mow lawn 🔁 every week');
    expect(next && next.kind === 'task' ? next.dates.due : '').toBe('2026-09-08');
    expect(next && next.kind === 'task' ? next.checked : null).toBe(false);

    // The completed occurrence is archived with the done stamp.
    const done = out.archive?.[0];
    expect(done?.checked).toBe(true);
    expect(done?.dates.done).toBe('2026-09-01');
  });

  test('advances a start date too', () => {
    const doc = parse('- [ ] Review 🔁 every 2 weeks 🛫 2026-09-01 📅 2026-09-04\n');
    const out = complete(doc, { match: 'Review' }, { done: '2026-09-04', rng: seededRng(1) });
    const next = out.timeline[0];
    expect(next && next.kind === 'task' ? next.dates.start : '').toBe('2026-09-15');
    expect(next && next.kind === 'task' ? next.dates.due : '').toBe('2026-09-18');
  });

  test('recurring task round-trips and stays recurring', () => {
    const doc = parse('- [ ] Water plant 🔁 daily\n');
    const out = complete(doc, { match: 'Water' }, { done: '2026-09-01', rng: seededRng(1) });
    const next = out.timeline[0];
    expect(next && next.kind === 'task' ? next.text : '').toBe('Water plant 🔁 daily');
    expect(parseRecurrence((next && next.kind === 'task' ? next.text : '') ?? '')).toEqual({
      count: 1,
      unit: 'day',
    });
  });

  test('a non-recurring task still archives as before', () => {
    const doc = parse('- [ ] One-off 📅 2026-09-01\n');
    const out = complete(doc, { match: 'One-off' }, { done: '2026-09-01', rng: seededRng(1) });
    expect(out.timeline).toHaveLength(0);
    expect(out.archive?.[0]?.text).toBe('One-off');
  });
});

describe('ticking by hand matches closing', () => {
  const weekly = (box: string, date: string, extra = '') =>
    `- [${box}] Mow 🔁 every week 📅 ${date}${extra}\n`;
  const openMows = (out: string) => out.split('## Archive')[0]!.match(/Mow/g)?.length ?? 0;

  test('formatting a ticked repeat equals completing it', () => {
    const doc = parse(weekly(' ', '2026-09-01'));
    const closed = complete(doc, { match: 'Mow' }, { done: '2026-09-02' });
    expect(rt(weekly('x', '2026-09-01'), '2026-09-02')).toBe(
      '- [ ] Mow 🔁 every week 📅 2026-09-08\n\n## Archive\n\n' +
        '- [x] Mow 🔁 every week 📅 2026-09-01 ✅ 2026-09-02\n',
    );
    expect(closed.timeline).toHaveLength(1);
  });

  test('a repeat another tool already created is not duplicated', () => {
    const out = rt(weekly(' ', '2026-09-08') + weekly('x', '2026-09-01', ' ✅ 2026-09-01'));
    expect(openMows(out)).toBe(1);
  });

  test('that holds for a rule only the other tool can read', () => {
    const line = (box: string, date: string) => `- [${box}] Mass 🔁 every Sunday 📅 ${date}\n`;
    const out = rt(line(' ', '2026-09-13') + line('x', '2026-09-06'));
    expect(out.split('## Archive')[1]).toContain('2026-09-06');
  });

  test('two ticked repeats of one series leave a single next one', () => {
    const out = rt(weekly('x', '2026-09-01') + weekly('x', '2026-09-08'));
    expect(out).toContain('- [ ] Mow 🔁 every week 📅 2026-09-15');
    expect(openMows(out)).toBe(1);
  });

  test('two ticked undated repeats leave a single next one', () => {
    const out = rt('- [x] Tidy 🔁 daily\n- [x] Tidy 🔁 daily\n');
    expect(out.split('## Archive')[0]!.match(/Tidy/g)).toHaveLength(1);
  });

  test('a ✅ date with no next repeat ends the series', () => {
    expect(openMows(rt(weekly('x', '2026-09-01', ' ✅ 2026-09-01')))).toBe(0);
  });

  test('an unreadable rule stays put when ticked, and is refused by complete', () => {
    const src = '- [x] Mass 🔁 every Sunday 📅 2026-09-06\n';
    expect(rt(src)).toBe(src);
    const open = parse(src.replace('[x]', '[ ]'));
    expect(() => complete(open, { match: 'Mass' }, { done: '2026-09-06' })).toThrow(/cancel/);
  });
});

describe('the next repeat keeps its subtasks', () => {
  test('open, dated forward, including ones already ticked off', () => {
    const start = [
      '- [ ] Review 🔁 every week 📅 2026-09-04',
      '\t- [x] Inbox 📅 2026-09-03',
      '\t- [-] Dropped',
      '\t- [ ] Calendar',
    ].join('\n');
    const midweek = rt(start);
    const out = rt(midweek.replace('- [ ] Review', '- [x] Review'));
    const open = out.split('## Archive')[0]!;
    expect(open).toContain('- [ ] Review 🔁 every week 📅 2026-09-11');
    expect(open).toContain('\t- [ ] Inbox 📅 2026-09-10');
    expect(open).toContain('\t- [ ] Calendar');
    expect(open).not.toContain('Dropped');
    expect(rt(out)).toBe(out);
  });

  test('undated tasks below follow the next repeat', () => {
    const src = '- [x] Genesis 🔁 every week 📅 2026-09-01\n- [ ] Exodus\n- [ ] Z 📅 2026-09-05\n';
    const open = rt(src).split('## Archive')[0]!;
    expect(open.indexOf('Z')).toBeLessThan(open.indexOf('Genesis'));
    expect(open.indexOf('Genesis')).toBeLessThan(open.indexOf('Exodus'));
  });

  test('unarchive still restores the closed one', () => {
    const doc = parse('- [ ] Mow 🔁 every week 📅 2026-09-01\n');
    const closed = complete(doc, { match: 'Mow' }, { done: '2026-09-01' });
    expect(unarchive(closed, { match: 'Mow' }).archive).toBeNull();
  });
});
