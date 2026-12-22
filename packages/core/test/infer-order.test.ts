import { describe, expect, test } from 'vitest';
import { format, formatWithInferredOrder, parse } from '../src/index.js';

const canonicalAfter = (src: string): string => {
  const out = formatWithInferredOrder(parse(src));
  expect(format(parse(out))).toBe(out);
  return out;
};

describe('formatWithInferredOrder', () => {
  test('a start-only parent moves by its inferred due without writing the date', () => {
    const src = [
      '- [ ] 🏁 Swimming competition 📅 2026-12-07',
      '',
      '- [ ] [[Interswitch P2P Mentorship]] 🛫 2026-11-30',
      '\t- [ ] Opening session 📅 2026-12-06',
      '\t- [ ] First session 🛫 2026-12-07',
      '',
      '- [ ] 🏁 Christmas break begins 📅 2026-12-21',
      '',
    ].join('\n');

    const out = canonicalAfter(src);
    expect(out.indexOf('Interswitch')).toBeLessThan(out.indexOf('🏁 Swimming competition'));
    const parent = out.split('\n').find((line) => line.includes('Interswitch'));
    expect(parent).not.toContain('📅');
  });

  test('a due-only parent moves by its inferred start but keeps its written sort key', () => {
    const src = [
      '- [ ] Parent 📅 2026-12-31',
      '\t- [ ] Child 🛫 2026-12-05',
      '- [ ] 🏁 E1 📅 2026-12-01',
      '- [ ] A 📅 2027-01-10',
      '',
    ].join('\n');

    const out = canonicalAfter(src);
    const parent = out.split('\n').find((line) => line.includes('Parent'));
    expect(parent).not.toContain('🛫');
    expect(out.indexOf('🏁 E1')).toBeLessThan(out.indexOf('Parent'));
    expect(out.indexOf('Parent')).toBeLessThan(out.indexOf('A 📅 2027-01-10'));
  });

  test('with no event boundary, a due-only parent does not jump ahead on its inferred start', () => {
    const src = [
      '- [ ] A 📅 2026-12-10',
      '- [ ] Parent 📅 2026-12-31',
      '\t- [ ] Child 🛫 2026-12-05',
      '- [ ] B 📅 2026-12-20',
      '',
    ].join('\n');

    expect(canonicalAfter(src)).toBe(format(parse(src)));
  });

  test('an untouched document formats exactly as format does', () => {
    const src = '- [ ] A 📅 2026-12-10\n- [ ] B 🛫 2026-12-01\n';
    expect(formatWithInferredOrder(parse(src))).toBe(format(parse(src)));
  });

  test('the output is canonical and idempotent', () => {
    const src = [
      '- [ ] 🏁 E1 📅 2026-12-01',
      '- [ ] Parent 🛫 2026-11-30',
      '\t- [ ] Child 📅 2026-12-07',
      '',
    ].join('\n');
    const once = formatWithInferredOrder(parse(src));
    expect(format(parse(once))).toBe(once);
    expect(formatWithInferredOrder(parse(once))).toBe(once);
  });

  test('auto-archive and unknown lines still produce canonical output', () => {
    const src = [
      '- [ ] 🏁 E1 📅 2026-12-01',
      '- [x] Done ✅ 2026-11-30',
      '- [ ] Parent 🛫 2026-11-30',
      '\t- [ ] Child 📅 2026-12-07',
      'A prose line',
      '',
    ].join('\n');

    const out = canonicalAfter(src);
    expect(out).toContain('## Archive');
    expect(out).toContain('- [x] Done ✅ 2026-11-30');
    expect(out).toContain('A prose line');
  });
});
