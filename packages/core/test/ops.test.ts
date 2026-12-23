import { expect, test, describe } from 'vitest';
import {
  parse,
  add,
  set,
  rm,
  complete,
  cancel,
  unarchive,
  addEvent,
  removeEvent,
  closeTicked,
  OpError,
  seededRng,
} from '../src/index.js';
import { format, TODAY } from './helpers.js';
import type { TaskDocument, TaskNode } from '../src/index.js';

const rt = (doc: TaskDocument) => format(parse(format(doc)));
const rng = () => seededRng(42);

describe('add', () => {
  test('appends a task as a timeline root', () => {
    const doc = parse('- [ ] A\n');
    const out = add(doc, { text: 'B', due: '2026-08-10' });
    expect(out.timeline.length).toBe(2);
    expect(format(out)).toContain('- [ ] B 📅 2026-08-10');
  });

  test('nests a task under a matched parent', () => {
    const doc = parse('- [ ] Parent\n');
    const out = add(doc, { text: 'Child', parent: { match: 'Parent' } });
    const parent = out.timeline[0];
    expect(parent?.kind).toBe('task');
    if (parent?.kind === 'task') {
      expect(parent.children[0]?.text).toBe('Child');
    }
  });

  test('does not mutate the input document', () => {
    const doc = parse('- [ ] A\n');
    add(doc, { text: 'B' });
    expect(doc.timeline.length).toBe(1);
  });

  test('throws when the parent locator matches nothing', () => {
    const doc = parse('- [ ] A\n');
    expect(() => add(doc, { text: 'X', parent: { match: 'nope' } })).toThrow(OpError);
  });
});

describe('set', () => {
  test('updates text and dates', () => {
    const doc = parse('- [ ] A 📅 2026-08-10\n');
    const out = set(doc, { line: 0 }, { text: 'A2', due: '2026-08-11' });
    expect(format(out)).toBe('- [ ] A2 📅 2026-08-11\n');
  });

  test('clears a date when passed null', () => {
    const doc = parse('- [ ] A 📅 2026-08-10\n');
    const out = set(doc, { line: 0 }, { due: null });
    expect(format(out)).toBe('- [ ] A\n');
  });
});

describe('rm', () => {
  test('removes a leaf task', () => {
    const doc = parse('- [ ] A\n- [ ] B\n');
    const out = rm(doc, { match: 'A' });
    expect(out.timeline.length).toBe(1);
  });

  test('refuses a task with children unless recursive', () => {
    const doc = parse('- [ ] Parent\n  - [ ] Child\n');
    expect(() => rm(doc, { match: 'Parent' })).toThrow(OpError);
    const out = rm(doc, { match: 'Parent' }, { recursive: true });
    expect(out.timeline.length).toBe(0);
  });
});

describe('complete moves tasks to the archive', () => {
  test('a top-level dated task lands in the archive with a done date', () => {
    const doc = parse('- [ ] Ship 📅 2026-08-10\n');
    const out = complete(doc, { match: 'Ship' }, { done: '2026-08-09', rng: rng() });
    expect(out.timeline.length).toBe(0);
    expect(out.archive?.length).toBe(1);
    expect(out.archive?.[0]?.checked).toBe(true);
    expect(out.archive?.[0]?.dates.done).toBe('2026-08-09');
  });

  test('a nested completion records parent id and mints one if absent', () => {
    const doc = parse('- [ ] Parent\n  - [ ] Child\n');
    const out = complete(doc, { match: 'Child' }, { done: '2026-08-12', rng: rng() });
    const parent = out.timeline[0];
    expect(parent?.kind).toBe('task');
    const pid = parent?.kind === 'task' ? parent.props.id : undefined;
    expect(pid).toBeTruthy();
    expect(out.archive?.[0]?.props.parent).toBe(pid);
  });
});

describe('unarchive inverts complete', () => {
  test('dated top-level round-trips to the original canonical form', () => {
    const doc = parse('# T\n\n- [ ] Ship 🛫 2026-08-01 📅 2026-08-10\n');
    const done = complete(doc, { match: 'Ship' }, { done: '2026-08-09', rng: rng() });
    const back = unarchive(done, { match: 'Ship' });
    expect(rt(back)).toBe(format(doc));
  });

  test('undated root returns to the timeline, open (position is not restored)', () => {
    const src = [
      '# T',
      '',
      '- [ ] 🚩 M 📅 2026-08-10',
      '- [ ] Chore',
      '- [ ] Later 📅 2026-08-15',
    ].join('\n');
    const doc = parse(src);
    const done = complete(doc, { match: 'Chore' }, { done: '2026-08-12', rng: rng() });
    const back = unarchive(done, { match: 'Chore' });
    const out = format(back);
    expect(out).toContain('- [ ] Chore');
    expect(out).not.toContain('- [x] Chore');
    expect(out.match(/Chore/g)).toHaveLength(1);
  });

  test('nested task restores under its parent (parent keeps its id)', () => {
    const doc = parse('- [ ] Parent [id:: par001]\n  - [ ] Child\n');
    const done = complete(doc, { match: 'Child' }, { done: '2026-08-12', rng: rng() });
    const back = unarchive(done, { match: 'Child' });
    expect(rt(back)).toBe(format(doc));
    expect(back.archive).toBeNull();
  });

  test('refuses to unarchive a task whose ancestor is still archived', () => {
    const doc = parse('- [ ] Parent\n  - [ ] Child\n');
    // Completing the parent moves the whole subtree; Child now lives under an
    // archived Parent.
    const done = complete(doc, { match: 'Parent' }, { done: '2026-08-12', rng: rng() });
    expect(() => unarchive(done, { match: 'Child' })).toThrow(OpError);
  });
});

describe('cancel moves tasks to the archive as [-]', () => {
  test('a top-level task is archived as cancelled without a done date', () => {
    const doc = parse('- [ ] Drop legacy importer 📅 2026-08-10\n');
    const out = cancel(doc, { match: 'Drop' }, { rng: rng() });
    expect(out.timeline.length).toBe(0);
    expect(out.archive?.length).toBe(1);
    expect(out.archive?.[0]?.checked).toBe(true);
    expect(out.archive?.[0]?.cancelled).toBe(true);
    expect(out.archive?.[0]?.dates.done).toBeUndefined();
    expect(format(out)).toContain('- [-] Drop legacy importer 📅 2026-08-10');
  });

  test('cancelling a recurring task does not roll it forward', () => {
    const doc = parse('- [ ] Standup 🔁 daily 📅 2026-08-10\n');
    const out = cancel(doc, { match: 'Standup' }, { rng: rng() });
    expect(out.timeline.length).toBe(0);
    expect(out.archive?.length).toBe(1);
    expect(format(out)).toContain('- [-] Standup 🔁 daily 📅 2026-08-10');
  });

  test('a nested cancellation records the parent id and unarchive re-nests it', () => {
    const doc = parse('- [ ] Parent\n  - [ ] Child 📅 2026-08-10\n');
    const cancelled = cancel(doc, { match: 'Child' }, { rng: rng() });
    const parent = cancelled.timeline[0] as TaskNode;
    expect(parent.props.id).toBeTruthy();
    expect(cancelled.archive?.[0]?.props.parent).toBe(parent.props.id);

    const back = unarchive(cancelled, { match: 'Child' });
    const restoredParent = back.timeline[0] as TaskNode;
    expect(restoredParent.children[0]?.text).toBe('Child');
    expect(restoredParent.children[0]?.checked).toBe(false);
    expect(restoredParent.children[0]?.cancelled).toBe(false);
    expect(format(back)).toContain('\t- [ ] Child 📅 2026-08-10');
  });

  test('the whole subtree travels with a cancelled parent', () => {
    const doc = parse('- [ ] Parent\n  - [ ] Child\n');
    const out = cancel(doc, { match: 'Parent' }, { rng: rng() });
    expect(out.timeline.length).toBe(0);
    expect(out.archive?.[0]?.children[0]?.text).toBe('Child');
  });

  test('cancelling a checked task clears its done date', () => {
    const doc = parse('- [x] Already done ✅ 2026-08-01\n');
    const out = cancel(doc, { match: 'Already done' }, { rng: rng() });
    expect(out.archive?.[0]?.cancelled).toBe(true);
    expect(out.archive?.[0]?.dates.done).toBeUndefined();
  });

  test('completing a cancelled task makes it done', () => {
    const doc = parse('- [-] Dropped\n');
    const out = complete(doc, { match: 'Dropped' }, { done: '2026-08-09', rng: rng() });
    expect(out.archive?.[0]?.cancelled).toBe(false);
    expect(out.archive?.[0]?.dates.done).toBe('2026-08-09');
    expect(format(out)).toContain('- [x] Dropped ✅ 2026-08-09');
  });

  test('cancel refuses an unknown task', () => {
    const doc = parse('- [ ] A\n');
    expect(() => cancel(doc, { match: 'ghost' })).toThrow(OpError);
  });
});

describe('events', () => {
  test('addEvent adds a top-level milestone', () => {
    const doc = parse('- [ ] A\n');
    const out = addEvent(doc, 'Launch', '2026-08-10');
    expect(format(out)).toContain('- [ ] 🚩 Launch 📅 2026-08-10');
  });

  test('removeEvent deletes a milestone', () => {
    const doc = parse('- [ ] 🚩 Launch 📅 2026-08-10\n- [ ] A\n');
    const out = removeEvent(doc, { match: 'Launch' });
    expect(out.timeline.some((n) => n.kind === 'task' && n.isEvent)).toBe(false);
  });

  test('removeEvent refuses a non-event', () => {
    const doc = parse('- [ ] A\n');
    expect(() => removeEvent(doc, { match: 'A' })).toThrow(OpError);
  });
});

describe('closeTicked (what format runs first)', () => {
  test('moves a checked top-level task to the archive', () => {
    const doc = parse('- [x] Done 📅 2026-08-01 ✅ 2026-08-01\n- [ ] Open\n');
    const out = closeTicked(doc, { today: TODAY });
    expect(out.timeline.some((n) => n.kind === 'task' && n.text === 'Done')).toBe(false);
    expect(out.archive?.[0]?.text).toBe('Done');
  });

  test('moves a hand-authored cancelled task to the archive', () => {
    const doc = parse('- [-] Dropped\n- [ ] Open\n');
    const out = closeTicked(doc, { today: TODAY });
    expect(out.timeline.some((n) => n.kind === 'task' && n.text === 'Dropped')).toBe(false);
    expect(out.archive?.[0]?.cancelled).toBe(true);
  });

  test('records today when the checked task has no done date', () => {
    const doc = parse('- [x] Done, no date\n- [ ] Open\n');
    const out = closeTicked(doc, { today: TODAY });
    expect(out.archive?.[0]?.dates.done).toBe(TODAY);
  });

  test('records [parent::] for a nested checked task (parent keeps an id)', () => {
    const doc = parse('- [ ] Parent\n  - [ ] Child\n  - [x] DoneChild ✅ 2026-08-01\n');
    const out = closeTicked(doc, { today: TODAY });
    const parent = out.timeline[0] as TaskNode;
    expect(parent.props.id).toBeTruthy();
    expect(out.archive?.[0]?.props.parent).toBe(parent.props.id);
  });

  test('whole subtree travels with a checked parent', () => {
    const doc = parse('- [x] Parent ✅ 2026-08-01\n  - [ ] Child\n');
    const out = closeTicked(doc, { today: TODAY });
    expect(out.timeline.length).toBe(0);
    expect(out.archive?.[0]?.children[0]?.text).toBe('Child');
  });

  test('a completed event auto-archives like any completed task', () => {
    const doc = parse('- [x] 🚩 Done milestone 📅 2026-08-10 ✅ 2026-08-10\n- [ ] A\n');
    const out = closeTicked(doc, { today: TODAY });
    expect(out.timeline.some((n) => n.kind === 'task' && n.isEvent)).toBe(false);
    expect(out.archive?.[0]?.isEvent).toBe(true);
  });

  test('an open event is never auto-archived', () => {
    const doc = parse('- [ ] 🚩 Upcoming 📅 2026-08-10\n- [ ] A\n');
    const out = closeTicked(doc, { today: TODAY });
    expect(out.timeline.some((n) => n.kind === 'task' && n.isEvent)).toBe(true);
    expect(out.archive ?? []).toHaveLength(0);
  });
});

describe('format auto-archives completed tasks', () => {
  test('a checked task moves to the archive on format', () => {
    const out = format(parse('- [x] Done ✅ 2026-08-01\n- [ ] Open 📅 2026-08-10\n'));
    expect(out).toContain('## Archive');
    expect(out).toContain('- [x] Done ✅ 2026-08-01');
    const timeline = out.slice(0, out.indexOf('## Archive'));
    expect(timeline).toContain('Open');
  });

  test('auto-archive is idempotent', () => {
    const once = format(parse('- [x] Done ✅ 2026-08-01\n- [ ] Open\n'));
    const twice = format(parse(once));
    expect(twice).toBe(once);
  });

  test('unarchive restores an auto-archived nested task under its parent', () => {
    const src = '- [ ] Parent\n  - [x] Child ✅ 2026-08-01\n';
    const archived = closeTicked(parse(src), { today: TODAY });
    const back = unarchive(archived, { match: 'Child' });
    // Child is re-opened and re-nested under Parent; Parent keeps its id (ids
    // are stable and never stripped by the formatter).
    const parent = back.timeline[0] as TaskNode;
    expect(parent.props.id).toBeTruthy();
    expect(parent.children[0]?.text).toBe('Child');
    expect(parent.children[0]?.checked).toBe(false);
    expect(parent.children[0]?.props.parent).toBeUndefined();
    expect(back.archive ?? []).toHaveLength(0);
  });
});

describe('locators never guess', () => {
  const src = '- [ ] Parent\n\t- [ ] child one\n\t- [ ] child two\n';

  test('text matching several tasks is refused and lists them', () => {
    const doc = parse(src);
    expect(() => set(doc, { match: 'child' }, { text: 'X' })).toThrow(
      /@2\tchild one\n.*@3\tchild two/,
    );
    expect(() => rm(doc, { match: 'child' })).toThrow(OpError);
    expect(() => cancel(doc, { match: 'child' })).toThrow(OpError);
    expect(() => add(doc, { text: 'X', parent: { match: 'child' } })).toThrow(OpError);
  });

  test('a duplicated id is refused too', () => {
    const doc = parse('- [ ] A [id:: x]\n- [ ] B [id:: x]\n');
    expect(() => set(doc, { id: 'x' }, { text: 'X' })).toThrow(OpError);
  });

  test('archived copies do not make an open task ambiguous', () => {
    const doc = parse('- [ ] Mow\n\n## Archive\n\n- [x] Mow ✅ 2026-01-01\n');
    expect(format(set(doc, { match: 'Mow' }, { text: 'Mown' }))).toContain('- [ ] Mown');
  });
});

describe('dates are checked before they are written', () => {
  test('unreal dates are refused everywhere', () => {
    const doc = parse('- [ ] A\n');
    expect(() => add(doc, { text: 'B', due: '2026-13-45' })).toThrow(OpError);
    expect(() => set(doc, { line: 0 }, { due: 'tomorrow' })).toThrow(OpError);
    expect(() => complete(doc, { line: 0 }, { done: '2026-02-30' })).toThrow(OpError);
  });
});

describe('indented notes', () => {
  test('travel with their task and survive every operation', () => {
    const doc = parse('- [ ] A\n\ta note\n- [ ] B\n');
    expect(format(set(doc, { match: 'B' }, { text: 'C' }))).toBe('- [ ] A\n\ta note\n- [ ] C\n');
    const closed = complete(doc, { match: 'A' }, { done: '2026-01-01' });
    expect(format(closed)).toContain('- [x] A ✅ 2026-01-01\n\ta note');
  });
});

describe('closing a parent closes its subtasks', () => {
  const src = [
    '- [ ] Trip',
    '\t- [ ] Pack',
    '\t\t- [ ] Socks',
    '\t- [-] Visa',
    '\t- [x] Book ✅ 2026-01-02',
    '\ta note',
  ].join('\n');

  test('as done, keeping the state of those already closed', () => {
    const out = format(complete(parse(src), { match: 'Trip' }, { done: '2026-01-05' }));
    expect(out).toBe(
      [
        '## Archive',
        '',
        '- [x] Trip ✅ 2026-01-05',
        '\t- [x] Pack ✅ 2026-01-05',
        '\t\t- [x] Socks ✅ 2026-01-05',
        '\t- [-] Visa',
        '\t- [x] Book ✅ 2026-01-02',
        '\ta note',
        '',
      ].join('\n'),
    );
  });

  test('as cancelled when the parent is cancelled', () => {
    const out = format(cancel(parse(src), { match: 'Trip' }));
    expect(out).toContain('\t- [-] Pack\n\t\t- [-] Socks\n');
    expect(out).toContain('- [x] Book ✅ 2026-01-02');
  });

  test('ticking the parent by hand does the same', () => {
    const ticked = format(parse(src.replace('[ ] Trip', '[x] Trip')), '2026-01-05');
    expect(ticked).toBe(format(complete(parse(src), { match: 'Trip' }, { done: '2026-01-05' })));
  });

  test('reopening it reopens only the subtasks that closed with it', () => {
    const closed = complete(parse(src), { match: 'Trip' }, { done: '2026-01-05' });
    const trip = unarchive(closed, { match: 'Trip' }).timeline[0] as TaskNode;
    const state = (n: TaskNode) => [n.text, n.checked];
    const kids = trip.children.filter((c): c is TaskNode => c.kind === 'task');
    expect(kids.map(state)).toEqual([
      ['Pack', false],
      ['Visa', true],
      ['Book', true],
    ]);
    expect((kids[0]!.children[0] as TaskNode).checked).toBe(false);
  });

  test('the next repeat still starts with open subtasks', () => {
    const doc = parse('- [ ] Review 🔁 every week 📅 2026-01-02\n\t- [ ] Inbox\n');
    const [open, archive] = format(
      complete(doc, { match: 'Review' }, { done: '2026-01-02' }),
    ).split('## Archive');
    expect(open).toContain('\t- [ ] Inbox');
    expect(archive).toContain('\t- [x] Inbox ✅ 2026-01-02');
  });
});
