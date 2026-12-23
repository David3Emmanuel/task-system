# Task-System Markdown Format

Task-System is a task format built on plain Markdown. It reads the
[Obsidian Tasks](https://publish.obsidian.md/tasks/) line syntax, accepts loosely
written notes, and always writes them back in one standard form, called **canon**.

This document defines the format. `@task-system/core` implements it.

---

## 1. Canon

A note is in canonical form when open tasks run from most to least urgent, closed
tasks are in the archive, and every line is written in the standard style.

1. **Order.** Open tasks sort by due date, or by start date if there is no due
   date. A parent counts as its most urgent open subtask.
2. **Undated tasks** stick to the dated task above them, or stay at the top if
   there is none.
3. **Milestones** sort by date like anything else. Tasks due the same day go above
   them.
4. **Whole tasks only.** Formatting may move a task. It never splits, renames, or
   reschedules one.
5. **Ticking equals closing.** Both record a missing `✅` date, create the next
   repeat unless it already exists, and archive the task.
6. **Unreadable dates and repeat rules** stay as written and are reported.
7. **Commands** change only the task they name, plus its archive links and next
   repeat.
8. **Today's date** never affects sorting or layout. It is only used to record a
   closing or to report.

The sections below give the details.

---

## 2. Document structure

A document has up to four regions, in this order:

```
---                      <- 1. frontmatter (optional, verbatim YAML)
tags: [work]
---
# Project               <- 2. title (optional, single H1)

- [ ] 🚩 Kickoff 📅 2026-03-02   <- 3. timeline (nested tasks + milestones)
- [ ] Write spec 📅 2026-03-06
	- [ ] Draft
	- [ ] Review

## Archive              <- 4. archive (optional trailing H2 + closed tasks)

- [x] Set up repo ✅ 2026-03-01
- [-] Dropped idea
```

| Region | Heading | Contents |
| --- | --- | --- |
| 1. Frontmatter | `---` fences | Raw YAML, preserved verbatim. |
| 2. Title | `# ` H1 | Optional single line; anything after it is the timeline. |
| 3. Timeline | none | Nested list of open tasks and milestones. |
| 4. Archive | `## Archive` | Closed tasks (done and cancelled). |

The archive header is the exact string `## Archive` and must be the last region. The
archive is ordered by `✅` date, then by text, with undated tasks last.

One blank line separates the regions. There are none between tasks.

---

## 3. Task lines

A task is a checkbox bullet:

```
- [ ] Read the docs 📅 2026-03-05
- [x] Shipped ✅ 2026-03-01
- [-] Dropped idea
```

- Bullet markers `-`, `*`, `+` are all accepted; canon uses `-`.
- The checkbox is `[ ]` (open), `[x]` / `[X]` (done), or `[-]` (cancelled). Done
  and cancelled are both **closed**. A cancelled task keeps its own marker and
  carries no `✅` date.
- The rest of the line holds an optional milestone marker, date fields, tool
  properties, and free text. Anything the format does not model, such as `#tags`
  or `⏫`, stays in the text exactly as written.

Canon writes the parts in this order:

```
- [ ] 🚩 Text 🛫 start 📅 due ✅ done ➕ created [id:: x] [parent:: y]
```

### Date fields

Each field is a marker immediately followed by a real calendar date in
`YYYY-MM-DD` form.

| Field | Emoji | ASCII / dataview |
| --- | --- | --- |
| start | `🛫 2026-03-01` | `[start:: 2026-03-01]` |
| due | `📅 2026-03-05` | `[due:: 2026-03-05]` |
| done | `✅ 2026-03-06` | `[done:: 2026-03-06]` |
| created | `➕ 2026-02-20` | `[created:: 2026-02-20]` |

Canon uses the emoji form. Fields are read from anywhere on the line. If a field is
repeated, the first one counts and later ones are dropped.

A marker followed by anything else, such as `📅 tomorrow` or `📅 2026-13-45`, stays
in the text as written. The task is treated as not having that date, and `validate`
reports it. Commands refuse to write such a date.

### Milestones

A task marked `🚩` is a **milestone** (an "event" in the code and in `--event`): a
date that matters, not work to do. It has no effect on other tasks.

```
- [ ] 🚩 Kickoff 📅 2026-03-02
```

Milestones are always top-level and need a `📅` date. Close one once it has passed;
`validate` mentions those still open after their date.

`🏁` is not a milestone marker. The Obsidian Tasks plugin uses it for its "on
completion" field (`🏁 delete`), so it stays in the text. `tsk migrate` converts notes
that used it for milestones.

### Repeating tasks

A task can carry a `🔁` rule in its text:

```
- [ ] Mow lawn 🔁 every week 📅 2026-09-01
- [ ] Standup notes 🔁 daily
- [ ] Backup 🔁 every 2 weeks
```

Accepted rules, case-insensitive:

| Unit | Forms |
| --- | --- |
| Days | `daily`, `every day`, `every <n> days` |
| Weeks | `weekly`, `every week`, `biweekly`, `every <n> weeks` |
| Months | `monthly`, `every month`, `every <n> months` |
| Years | `yearly`, `every year`, `every <n> years` |

The whole rule must match. `every weekday` and `every week on Sunday` are not
accepted, and are never read as the nearest rule that is. Section 5 covers what
happens when a repeating task is closed.

### Tool properties

Commands add these when two regions need to refer to each other. People never need
to type them, and formatting never removes them.

| Property | Meaning |
| --- | --- |
| `[id:: <base36>]` | Stable identifier. |
| `[parent:: <id>]` | The parent an archived subtask came from. |
| `[section:: …]` | Legacy. Preserved if present, otherwise ignored. |

---

## 4. Nesting and other lines

**Indentation.** Leading whitespace sets depth, with a tab counting as 2 columns. A
task attaches to the nearest task above it that is indented less. Canon uses one tab
per level.

**Comments.** A run of `%% … %%` lines directly above a task belongs to that task
and moves with it. A blank line breaks the link, and the comment is then kept as an
unknown line.

```
%% owner: dave
- [ ] Write the thing
```

**Unknown lines.** Any line that is not a task, such as prose or a stray header, is
kept as written and holds its place in the list while tasks sort around it. One
indented under a task belongs to that task and moves with it.

---

## 5. Closing tasks

Ticking a box by hand and running `tsk close` give the same result. A hand-ticked
task is processed the next time the note is formatted or a command saves it.

Closing a task:

1. records today's date as `✅` if it has none (never for a cancelled task);
2. creates the next repeat, if it has a `🔁` rule;
3. closes its open subtasks the same way, as done with the same `✅` date or as
   cancelled. Subtasks already closed keep their own state, and none of them creates
   a next repeat;
4. moves it to the archive with its subtasks. If its parent stays open, `[parent::]`
   records where it came from.

A hand-ticked task gets the date it was processed, which may be later than the day
it was ticked. `reopen` clears the closed state and returns a task to its parent, or
to the timeline if it had none. Subtasks with the same state and `✅` date are taken
to have closed with it, and reopen too.

### The next repeat

The next repeat has the same text, comments, and subtasks. Its subtasks are open,
and every start and due date moves forward by the rule, counted from the task's own
dates. It takes the closed task's place before sorting, so undated tasks stuck to
the old one stick to the new one.

Subtasks already ticked off and archived come back too. Cancelled ones do not, and a
repeating subtask is not copied twice.

Other tools, including the Obsidian Tasks plugin, may already have created it. It
counts as existing if a task beside the closed one, under the same parent, has the
same text and rule and a later date, whether or not it has been closed too. If the
closed task had no date, an open undated one counts.

The first matching row applies:

| Situation | Result |
| --- | --- |
| Cancelled | Archive. The series ends. |
| The next repeat exists | Archive. Add nothing. |
| The rule is unreadable | Leave a ticked task as it is and report it. `close` refuses. |
| Ticked by hand, already has a `✅` date | Archive and report that the series has ended. |
| Anything else | Create the next repeat, then archive. |

---

## 6. Ordering

A task's **sort date** is the earliest of its due date and the sort dates of its open
subtasks. Its start date counts only if there are none of those: a parent that
started long ago is as urgent as what is left to do in it.

- Tasks with a sort date run from earliest to latest.
- On equal dates, milestones go last. Otherwise the written order is kept.
- A task with no sort date moves with the nearest dated task above it. If there is
  none, it stays at the top.
- Subtasks follow the same rules within their parent.

Position can carry meaning, so undated tasks are not collected at the bottom. Here
Exodus follows Genesis wherever it goes:

```
- [ ] Read Genesis 📅 2026-12-28
- [ ] Read Exodus
```

A parent stays whole even when its subtasks fall on both sides of a milestone. Trip
sorts by Book, its most urgent open subtask. Once Book is closed, Trip sorts by
Unpack and moves below Fly:

```
- [ ] Trip
	- [ ] Book 📅 2026-03-01
	- [ ] Unpack 🛫 2026-03-20
- [ ] 🚩 Fly 📅 2026-03-10
```

---

## 7. Guarantees

- **Stable.** Formatting a canonical note changes nothing.
- **Predictable.** The same note, formatted with the same date supplied as today,
  always gives the same result.
- **No overnight changes.** A canonical note stays canonical as time passes.
- **Limited edits.** A command changes the content of the task it names, its archive
  links, and its next repeat. That task, or the parent containing it, may move. If
  the note was not canonical beforehand, saving also brings the rest into canon.

The core never reads the clock. The CLI and the web app pass today's date in, which
also keeps tests repeatable. New ids come from a seeded generator for the same
reason.

---

## 8. Validation

`validate` reports issues without changing the note.

| Code | Severity | Meaning |
| --- | --- | --- |
| `EVENT_NO_DATE` | error | A milestone has no `📅` date. |
| `START_AFTER_DUE` | error | A task starts after its due date. |
| `INVALID_DATE` | warning | A date marker is not followed by a real date. |
| `UNREADABLE_REPEAT` | warning | A `🔁` rule is not one of the accepted forms. |
| `REPEAT_ENDED` | warning | A repeating task was ticked elsewhere and has no next repeat. |
| `UNSUPPORTED_LINE` | warning | A line is not a task and was left as written. |
| `CHILD_OUTSIDE_PARENT` | warning | A subtask's dates fall outside its parent's dates. |
| `DONE_NO_DATE` | info | A done task has no `✅` date. |
| `COMPLETED_IN_TIMELINE` | info | A closed task has not been archived yet. |
| `PASSED_MILESTONE` | info | A milestone is still open after its date. |
| `PARENT_DATE_HINT` | info | A parent has one date and its open subtasks imply the other. |

Only errors make `validate` fail, and no error depends on today's date.

### Parent date hints

When a parent has only a start or only a due date, its open subtasks may imply the
other:

- start only: the suggested due date is the latest date among them;
- due only: the suggested start date is the earliest date among them.

There is no hint if the suggestion would put the start after the due date. Hints are
information only: formatting never adds them. `validate --hints` shows nothing else.

---

## 9. CLI reference (`tsk`)

```
tsk <command> [file] [options]

  init                                   print an empty canonical document
  format <file> [--write|--check|--ast] [--json]
                                         preview, save, verify, or dump the AST
  validate <file> [--hints] [--json]     report issues (exit 1 on error)
  list <file> [--status open|done|cancelled] [--overdue] [--due-before D] [--json]
                                         list tasks; date filters show open ones
  add <file> "<text>" [--start D --due D --created D --parent LOC] [--event] [--json]
  set <file> LOC [--text T --start D --due D --created D] [--json]
  close <file> LOC [--done D | --cancel] [--seed N] [--json]
  reopen <file> LOC [--json]             move an archived task back to the timeline
  rm <file> LOC [--recursive] [--json]   remove a task or milestone
  migrate <file> [--write]               convert old 🏁 milestones to 🚩
  serve <file> [--port N] [--format]     serve the web app backed by <file>
```

- **Dates (`D`)** are real `YYYY-MM-DD` dates; anything else is refused. An empty
  value (`--due ""`) clears the date in `set`. `close` uses today if `--done` is
  left out.
- **Locators (`LOC`)** are `@N` (a line number), `#id`, or case-insensitive text. If
  text or an id matches more than one task, the command changes nothing and lists the
  matches. `set` and `rm` look in the archive only if nothing in the timeline matches.
- **Line numbers** start at 1 everywhere, including in JSON.
- **Unknown options** are refused.
- **`--status done`** includes cancelled tasks; `--status cancelled` shows only those.
- **Date filters** compare a task's own due date. `--overdue` means due before today;
  `--due-before D` does not include `D`. Both show open tasks, but `--due-before` can
  be combined with another `--status`.
- **Changing commands** (`add`, `set`, `close`, `reopen`, `rm`) print the lines they
  removed (`-`) and added (`+`). With `--dry-run` they save nothing. With `--json` they
  print the whole note and its issues instead.
- **Exit codes** are `0` for success, `1` for a failed check or operation, and `2`
  for incorrect usage.
