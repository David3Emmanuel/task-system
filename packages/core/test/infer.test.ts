import { describe, expect, test } from 'vitest';
import { parse } from '../src/index.js';
import { suggestParentDates } from '../src/infer.js';

const suggest = (src: string) => suggestParentDates(parse(src));

describe('parent date suggestions', () => {
  test('a start-only parent suggests its latest descendant date as due', () => {
    const out = suggest(
      ['- [ ] Parent 🛫 2026-11-30', '\t- [ ] A 📅 2026-12-04', '\t- [ ] B 🛫 2026-12-07'].join(
        '\n',
      ),
    );
    expect(out).toEqual([{ line: 0, text: 'Parent', field: 'due', value: '2026-12-07' }]);
  });

  test('a due-only parent suggests its earliest descendant date as start', () => {
    const out = suggest(
      ['- [ ] Parent 📅 2026-12-31', '\t- [ ] A 🛫 2026-12-04', '\t- [ ] B 📅 2026-12-20'].join(
        '\n',
      ),
    );
    expect(out).toEqual([{ line: 0, text: 'Parent', field: 'start', value: '2026-12-04' }]);
  });

  test('a parent with both dates gets no suggestion', () => {
    const out = suggest(
      ['- [ ] Parent 🛫 2026-11-30 📅 2026-12-31', '\t- [ ] Child 📅 2026-12-20'].join('\n'),
    );
    expect(out).toEqual([]);
  });

  test('a fully undated parent gets no suggestion', () => {
    const out = suggest(['- [ ] Parent', '\t- [ ] Child 📅 2026-12-20'].join('\n'));
    expect(out).toEqual([]);
  });

  test('dates on deeper descendants count', () => {
    const out = suggest(
      ['- [ ] Parent 🛫 2026-11-30', '\t- [ ] Middle', '\t\t- [ ] Deep 📅 2026-12-09'].join('\n'),
    );
    expect(out).toEqual([{ line: 0, text: 'Parent', field: 'due', value: '2026-12-09' }]);
  });

  test('a single-dated descendant contributes that date', () => {
    const out = suggest(['- [ ] Parent 📅 2026-12-31', '\t- [ ] Child 📅 2026-12-05'].join('\n'));
    expect(out).toEqual([{ line: 0, text: 'Parent', field: 'start', value: '2026-12-05' }]);
  });

  test('closed descendants and their subtrees are ignored', () => {
    const out = suggest(
      [
        '- [ ] Parent 🛫 2026-11-30',
        '\t- [x] Done 📅 2026-12-20',
        '\t\t- [ ] Grandchild 📅 2027-01-01',
        '\t- [ ] Open 📅 2026-12-05',
      ].join('\n'),
    );
    expect(out).toEqual([{ line: 0, text: 'Parent', field: 'due', value: '2026-12-05' }]);
  });

  test('a closed parent gets no suggestion', () => {
    const out = suggest(['- [x] Parent 🛫 2026-11-30', '\t- [ ] Child 📅 2026-12-20'].join('\n'));
    expect(out).toEqual([]);
  });

  test('a suggestion that would invert the parent dates is suppressed', () => {
    expect(
      suggest(['- [ ] Parent 🛫 2026-12-10', '\t- [ ] Child 📅 2026-12-05'].join('\n')),
    ).toEqual([]);
    expect(
      suggest(['- [ ] Parent 📅 2026-12-01', '\t- [ ] Child 🛫 2026-12-10'].join('\n')),
    ).toEqual([]);
  });

  test('no dated open descendants means no suggestion', () => {
    expect(suggest(['- [ ] Parent 🛫 2026-11-30', '\t- [ ] Child'].join('\n'))).toEqual([]);
  });

  test('suggestions are returned in source order', () => {
    const out = suggest(
      [
        '- [ ] First 🛫 2026-11-01',
        '\t- [ ] A 📅 2026-11-10',
        '- [ ] Second 🛫 2026-11-02',
        '\t- [ ] B 📅 2026-11-20',
      ].join('\n'),
    );
    expect(out.map((s) => [s.line, s.text])).toEqual([
      [0, 'First'],
      [2, 'Second'],
    ]);
  });
});
