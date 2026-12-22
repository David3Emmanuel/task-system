import { expect, test, describe } from 'vitest';
import { validate, hasBlockingErrors } from '../src/validate.js';
import { parse } from '../src/index.js';
import type { Issue, Severity } from '../src/validate.js';

const codes = (issues: Issue[]) => issues.map((i) => i.code);
const bySeverity = (issues: Issue[], s: Severity) => issues.filter((i) => i.severity === s);

describe('clean documents', () => {
  test('a valid timeline with events has no errors', () => {
    const src = [
      '- [ ] 🚩 M 📅 2026-08-10',
      '- [ ] Fine 📅 2026-08-05',
      '- [ ] Later 🛫 2026-08-12 📅 2026-08-15',
    ].join('\n');
    expect(bySeverity(validate(parse(src)), 'error')).toEqual([]);
  });

  test('an empty document validates clean', () => {
    expect(validate(parse(''))).toEqual([]);
  });

  test('hasBlockingErrors is false with only warnings/info', () => {
    const issues = validate(parse('%% orphan\n\n- [ ] A\n'));
    expect(hasBlockingErrors(issues)).toBe(false);
  });
});

describe('events', () => {
  test('EVENT_NO_DATE: an event without a date', () => {
    const issues = validate(parse('- [ ] 🚩 Undated event\n'));
    expect(codes(issues)).toContain('EVENT_NO_DATE');
    expect(bySeverity(issues, 'error')).toHaveLength(1);
  });
});

describe('unknown lines', () => {
  test('UNSUPPORTED_LINE: an unrecognized line is a warning', () => {
    const issues = validate(parse('Some prose\n- [ ] A\n'));
    expect(codes(issues)).toContain('UNSUPPORTED_LINE');
    expect(bySeverity(issues, 'warning')).toHaveLength(1);
  });
});

describe('task field constraints', () => {
  test('START_AFTER_DUE: start is later than due', () => {
    const issues = validate(parse('- [ ] Bad 🛫 2026-08-10 📅 2026-08-01\n'));
    expect(codes(issues)).toContain('START_AFTER_DUE');
    expect(bySeverity(issues, 'error')).toHaveLength(1);
  });

  test('a valid start<=due produces no error', () => {
    const issues = validate(parse('- [ ] Ok 🛫 2026-08-01 📅 2026-08-10\n'));
    expect(codes(issues)).not.toContain('START_AFTER_DUE');
  });

  test('DONE_NO_DATE: a checked task without a done date is info', () => {
    const issues = validate(parse('- [x] Checked, no date\n'));
    expect(codes(issues)).toContain('DONE_NO_DATE');
    expect(bySeverity(issues, 'info').some((i) => i.code === 'DONE_NO_DATE')).toBe(true);
  });

  test('COMPLETED_IN_TIMELINE: a checked task still in the timeline is info', () => {
    const issues = validate(parse('- [x] Done but not archived ✅ 2026-08-01\n'));
    expect(codes(issues)).toContain('COMPLETED_IN_TIMELINE');
  });

  test('a cancelled task has no DONE_NO_DATE issue', () => {
    const issues = validate(parse('- [-] Dropped\n'));
    expect(codes(issues)).toContain('COMPLETED_IN_TIMELINE');
    expect(codes(issues)).not.toContain('DONE_NO_DATE');
  });
});

describe('parent/child agreement', () => {
  test('CHILD_OUTSIDE_PARENT: a child whose dates fall outside its parent', () => {
    const src = [
      '- [ ] 🚩 E1 📅 2026-03-01',
      '- [ ] Dated parent 📅 2026-06-01',
      '  - [ ] Late child 🛫 2026-12-01',
      '- [ ] 🚩 E2 📅 2026-09-01',
    ].join('\n');
    const issues = validate(parse(src));
    expect(codes(issues)).toContain('CHILD_OUTSIDE_PARENT');
    expect(bySeverity(issues, 'warning').some((i) => i.code === 'CHILD_OUTSIDE_PARENT')).toBe(true);
  });

  test('no warning when the child fits its parent', () => {
    const src = [
      '- [ ] 🚩 E1 📅 2026-03-01',
      '- [ ] Dated parent 📅 2026-06-01',
      '  - [ ] Child 📅 2026-05-01',
      '- [ ] 🚩 E2 📅 2026-09-01',
    ].join('\n');
    expect(codes(validate(parse(src)))).not.toContain('CHILD_OUTSIDE_PARENT');
  });

  test('no warning under an undated parent', () => {
    const src = [
      '- [ ] 🚩 E1 📅 2026-03-01',
      '- [ ] Parent',
      '  - [ ] Child 🛫 2026-12-01',
      '- [ ] 🚩 E2 📅 2026-09-01',
    ].join('\n');
    expect(codes(validate(parse(src)))).not.toContain('CHILD_OUTSIDE_PARENT');
  });
});

describe('dates and repeats that cannot be read', () => {
  test('INVALID_DATE: in the timeline and the archive', () => {
    const src =
      '- [ ] A 📅 tomorrow\n- [ ] B [due:: 2026-13-45]\n\n## Archive\n\n- [x] C ✅ nope\n';
    expect(codes(validate(parse(src))).filter((c) => c === 'INVALID_DATE')).toHaveLength(3);
  });

  test('UNREADABLE_REPEAT', () => {
    expect(codes(validate(parse('- [ ] A 🔁 every weekday\n')))).toContain('UNREADABLE_REPEAT');
    expect(codes(validate(parse('- [ ] A 🔁 every week\n')))).toEqual([]);
  });

  test('REPEAT_ENDED: ticked with a date but no next repeat', () => {
    const ticked = '- [x] A 🔁 daily 📅 2026-01-01 ✅ 2026-01-01\n';
    expect(codes(validate(parse(ticked)))).toContain('REPEAT_ENDED');
    const withNext = ticked + '- [ ] A 🔁 daily 📅 2026-01-02\n';
    expect(codes(validate(parse(withNext)))).not.toContain('REPEAT_ENDED');
  });
});

describe('today', () => {
  test('PASSED_MILESTONE is info, and only for open milestones before today', () => {
    const doc = parse('- [ ] 🚩 M 📅 2026-01-10\n');
    const passed = validate(doc, { today: '2026-01-11' });
    expect(passed.map((i) => [i.code, i.severity])).toEqual([['PASSED_MILESTONE', 'info']]);
    expect(validate(doc, { today: '2026-01-10' })).toEqual([]);
    expect(validate(doc)).toEqual([]);
  });
});

describe('parent date hints', () => {
  test('PARENT_DATE_HINT is an info carrying the parent line and date', () => {
    const src = ['- [ ] Parent 🛫 2026-11-30', '\t- [ ] Child 📅 2026-12-07'].join('\n');
    const issues = validate(parse(src));
    const hint = issues.find((i) => i.code === 'PARENT_DATE_HINT');
    expect(hint).toMatchObject({ severity: 'info', line: 0 });
    expect(hint?.message).toContain('has a start but no due');
    expect(hint?.message).toContain('end 2026-12-07');
    expect(hasBlockingErrors(issues)).toBe(false);
  });

  test('a due-only parent gets the mirror hint', () => {
    const src = ['- [ ] Parent 📅 2026-12-31', '\t- [ ] Child 🛫 2026-12-04'].join('\n');
    const hint = validate(parse(src)).find((i) => i.code === 'PARENT_DATE_HINT');
    expect(hint?.message).toContain('has a due but no start');
    expect(hint?.message).toContain('begin 2026-12-04');
  });

  test('no hint when the parent has both dates, no dates, or no dated subtasks', () => {
    const both = '- [ ] Parent 🛫 2026-11-30 📅 2026-12-31\n\t- [ ] Child 📅 2026-12-07';
    const none = '- [ ] Parent\n\t- [ ] Child 📅 2026-12-07';
    const undatedChild = '- [ ] Parent 🛫 2026-11-30\n\t- [ ] Child';
    for (const src of [both, none, undatedChild]) {
      expect(validate(parse(src)).some((i) => i.code === 'PARENT_DATE_HINT')).toBe(false);
    }
  });

  test('no hint when the implied date would invert the parent dates', () => {
    const src = ['- [ ] Parent 🛫 2026-12-10', '\t- [ ] Child 📅 2026-12-05'].join('\n');
    expect(validate(parse(src)).some((i) => i.code === 'PARENT_DATE_HINT')).toBe(false);
  });
});

describe('issue metadata', () => {
  test('issues carry a 0-based source line', () => {
    const issues = validate(parse('Some prose\n- [ ] A\n'));
    const line = issues.find((i) => i.code === 'UNSUPPORTED_LINE')?.line;
    expect(line).toBe(0);
  });

  test('hasBlockingErrors is true when any error exists', () => {
    const issues = validate(parse('- [ ] 🚩 No date\n'));
    expect(hasBlockingErrors(issues)).toBe(true);
  });
});
