# Task-System Markdown Format

Task-System is a deterministic, AI-friendly task format built on plain Markdown.
It is a superset of the [Obsidian Tasks](https://publish.obsidian.md/tasks/) line
syntax: the parser reads hand-edited files tolerantly, and the formatter emits a
canonical form that is **idempotent**, **confluent** (input order does not matter),
and **id-stable** (it never invents or strips tool properties).

This document is the single reference for the format. The parser, formatter,
validator, and ordering logic in `@task-system/core` are the implementation; see
`src/model.ts`, `src/parser.ts`, `src/formatter.ts`, `src/validate.ts`, and
`src/sections.ts`.

---

## 1. Document structure

A document has up to four regions, in this order:

```
---                      <- 1. frontmatter (optional, verbatim YAML)
tags: [work]
---
# Project               <- 2. title (optional, single H1)

- [ ] 🏁 Kickoff 📅 2026-03-02   <- 3. timeline (nested tasks + events)
- [ ] Write spec 📅 2026-03-06
	- [ ] Draft
	- [ ] Review

## Archive              <- 4. archive (optional trailing H2 + closed tasks)

- [x] Set up repo ✅ 2026-03-01
- [-] Dropped idea
```

| Region | Heading | Contents |
| --- | --- | --- |
| 1. Frontmatter | `---` fences | Raw YAML, preserved verbatim and unmodeled. |
| 2. Title | `# ` H1 | Optional single line; anything after it is the timeline. |
| 3. Timeline | — | Nested list of tasks and events. No headers here. |
| 4. Archive | `## Archive` | Closed tasks (done and cancelled), moved here by `complete` / `cancel`. |

The archive header is the exact string `## Archive` and must be the last region.

---

## 2. Task lines

A task is a checkbox bullet:

```
- [ ] Read the docs 📅 2026-03-05
- [x] Shipped ✅ 2026-03-01
- [-] Dropped idea
```

- Bullet markers `-`, `*`, `+` are all accepted; the formatter emits `-`.
- The checkbox is `[ ]` (open), `[x]` / `[X]` (done), or `[-]` (cancelled).
  Done and cancelled are both **closed**; cancelled is a distinct state that
  keeps its own marker and carries no completion date. Closed tasks are
  archived by `format` (see §4).
- After the checkbox, the remainder is split into:
  - an optional **event marker** `🏁`,
  - recognized **date fields** (emoji and ASCII forms),
  - tool **props** (`[id::]`, `[parent::]`, `[section::]`),
  - free **text**, which may contain unmodeled tokens (`#tags`, `⏫`, prose) kept
    verbatim in their original relative order — except `🔁`, which is read as a
    recurrence rule (below).

### Date fields

Four date fields are modeled. Each requires the marker immediately followed by a
valid `YYYY-MM-DD` date (matching how the Obsidian Tasks plugin reads a line).

| Field | Emoji | ASCII / dataview |
| --- | --- | --- |
| start | `🛫 2026-03-01` | `[start:: 2026-03-01]` |
| due | `📅 2026-03-05` | `[due:: 2026-03-05]` |
| done | `✅ 2026-03-06` | `[done:: 2026-03-06]` |
| created | `➕ 2026-02-20` | `[created:: 2026-02-20]` |

The emoji form is canonical. Fields are extracted from anywhere on the line;
the **first occurrence of a repeated field wins** and later duplicates are
dropped. A date-like token that is not a valid `YYYY-MM-DD` is left in the text
and never promoted to a real field.

### Recurrence

A task can carry a `🔁` recurrence rule in its text (Obsidian-style). When a
recurring task is completed, it **rolls forward**: the completed occurrence is
archived and a new open occurrence is placed in the timeline with its
`🛫`/`📅` dates advanced by the rule. The rule is anchored to the task's own
dates — there is **no wall-clock**.

```
- [ ] Mow lawn 🔁 every week 📅 2026-09-01
- [ ] Standup notes 🔁 daily
- [ ] Backup 🔁 every 2 weeks
```

Accepted forms (after `🔁`, case-insensitive): `daily` / `every day` /
`every <n> days`, `weekly` / `every week` / `biweekly` / `every <n> weeks`,
`monthly` / `every month` / `every <n> months`, `yearly` / `every year` /
`every <n> years`. Removing the `🔁` makes it a normal one-off task again.
Completing a recurring task rolls it forward; **cancelling** one archives it
without creating a next occurrence.

### Events (milestones)

A task bearing the `🏁` marker is an **event**. Events are always top-level and
carry a single `📅 due` date. They are sorted among the tasks by that date; they
do not partition the timeline. They are conventionally left open (`[ ]`).

```
- [ ] 🏁 Kickoff 📅 2026-03-02
```

### Tool properties

Properties in brackets are **tool-assigned**. Humans never type them; operations
add them only when a cross-reference is structurally required, and the formatter
never invents or strips them.

| Property | Meaning |
| --- | --- |
| `[id:: <base36>]` | Stable identifier, minted when a task needs a cross-region reference. |
| `[parent:: <id>]` | Link to a parent living in a different region (used by archiving). |
| `[section:: <event-date>\|start]` | Legacy; no longer written. Preserved if present. |

Example:

```
- [ ] Parent [id:: 3f9k2a]
- [x] Child ✅ 2026-03-01 [parent:: 3f9k2a]
```

---

## 3. Nesting, comments, and unknown lines

### Indentation

Leading whitespace (a tab counts as 2 columns) sets depth via a stack; a node
attaches to the nearest strictly-shallower open task. The formatter renormalizes
indentation to **one tab per level**; space-indented input is converted.

```
- [ ] Parent
	- [ ] Child 1
	- [ ] Child 2
		- [ ] Grandchild
```

### Comments

A contiguous run of `%% … %%` comment lines with no blank line between them and
the following task binds to that task:

```
%% owner: dave
- [ ] Write the thing
```

A blank line breaks the binding; an orphan comment run is preserved as an
unknown line rather than dropped.

### Unknown lines

The parser is tolerant: any line it cannot interpret (stray headers, prose,
malformed bullets) is preserved **position-stable** as an unknown node and passes
through formatting untouched. This guarantees round-tripping hand-edited files.

---

## 4. Canonical formatting

`format()` maps a parsed document back to canonical text. Guarantees:

- **Idempotent**: `format(format(x)) === format(x)`.
- **Deterministic**: same content in the same order gives the same output; there
  is no wall-clock. (Equal dates keep authored order, so input order can matter
  for ties.)
- **No wall-clock**: output is a pure function of the AST; a `✅ done` date is
  never invented.
- **Prop-stable**: the formatter never invents or strips `[id::]`, `[parent::]` —
  *except* when it canonicalizes a closed task into the archive (below), where
  it adds the minimal reversible bookkeeping that `complete` uses. Otherwise props
  are untouched.

### Auto-archiving

A closed task (done `[x]` or cancelled `[-]`) that was never explicitly archived
is moved into the archive by `format` (this is the canonical state). It uses the
same `[parent::]` bookkeeping as `complete`, so `unarchive` still restores it
under its parent. A closed task's subtree travels with it (including closed
events). `format` never adds a `✅` date, so a done task without one is
archived as-is.

A serialized line uses this order:

```
- [x] Text 🛫 start 📅 due ✅ done ➕ created [id:: x] [parent:: y]
- [-] Text 🛫 start 📅 due ➕ created [id:: x] [parent:: y]
```

`cancel` clears any `✅` date and stamps no date of its own, so a cancelled line
normally has no `✅` field.

---

## 5. Ordering

Events partition the timeline. With events `E1 < E2 < …`, the partitions are
`P0` (before `E1`), `P1` (`E1..E2`), and so on.

A task's **current** partition is the number of events above it in the file. Its
**legal range** comes from its own dates:

- `start` → cannot sit before the last event at or before it (`lower`)
- `due` → cannot sit after the first event after it (`upper`)

The task is **clamped** into `[lower, upper]`: it moves only when its current
position violates its own dates, and then only to the nearest legal partition. A
task with no dates rides with the dated task above it; leading undated tasks stay
on top. Within a partition, tasks sort by anchor date (`start ?? due`); equal
dates keep authored order.

Nesting:

- A parent with `start` and/or `due` forces its whole subtree into the parent's
  partition. A child whose own dates rule that partition out is flagged
  (`CHILD_OUTSIDE_PARENT`), not split.
- A fully undated parent follows its children; if they land in different
  partitions it splits into `(part N)` fragments, each carrying one-sided clamped
  dates (`📅 E−1` before the boundary, `🛫 E+1` after it — never an inverted pair).
- Unknown (prose) lines stay position-stable.

`complete` / `cancel` / `unarchive` restore a nested task under its parent via
`[parent::]`. Top-level position is not stored, so an undated root unarchives to
the end of the timeline. (The old `[section::]` hint is no longer written; any
that remain are preserved but ignored.)

---

## 6. Validation

`validate()` reports issues without mutating. Severities:

- **error** — violates a hard invariant.
- **warning** — preserved but suspicious.
- **info** — allowed but noteworthy.

| Code | Severity | Meaning |
| --- | --- | --- |
| `EVENT_NO_DATE` | error | An event has no date (`📅`). |
| `START_AFTER_DUE` | error | A task starts after its due date. |
| `UNSUPPORTED_LINE` | warning | A line wasn't recognized as a task and was left as written. |
| `CHILD_OUTSIDE_PARENT` | warning | A subtask's dates fall outside the range set by its parent's dates. |
| `DONE_NO_DATE` | info | A done task (`[x]`) has no `✅` completion date. Cancelled tasks are exempt. |
| `COMPLETED_IN_TIMELINE` | info | A closed task (done or cancelled) is still in the main list. |
| `PARENT_DATE_HINT` | info | A parent has one date and its open subtasks imply the other. |

### Parent date hints

A parent with exactly one of `🛫 start` / `📅 due` often has the missing side
implied by its open subtasks:

- start-only → suggested `📅 due` is the latest descendant date
  (`due ?? start`);
- due-only → suggested `🛫 start` is the earliest descendant date
  (`start ?? due`).

Only open descendants in the timeline contribute; closed subtrees are ignored
because `format` archives them. If the implied date would fall before the
parent's start (or after its due), no hint is emitted. A parent with both dates,
no dates, or no dated open subtasks gets no hint.

The hint is **information only**: `format` never adds the date and placement is
unchanged. `tsk validate --hints` reports only these suggestions.

`tsk format --order` is a read-only preview of the canonical file with tasks
placed using the inferred dates. Inferred dates are used **only** to choose
event sections; sibling ordering and serialization still use the dates actually
written, so the preview is a fixed point of `format`. `tsk format --write
--order` persists that preview: because inference only narrows a task's legal
range, the written file is canonical and `--check` accepts it. Neither mode
adds a date.

`hasBlockingErrors(issues)` reports whether any error-level issue exists.

---

## 7. Determinism

Operations never use the wall-clock and take an explicit `done` date, so tests
are reproducible. Identifier minting uses an injectable seeded PRNG
(mulberry32), so a fixed seed produces byte-identical output.

---

## 8. CLI reference (`tsk`)

The `@task-system/cli` package exposes the `tsk` binary over this format:

```
tsk <command> [file] [options]

  init                                   print an empty canonical document
  format <file> [--write [--order]|--check|--ast|--order] [--json]
                                         canonicalize, verify, dump the AST, or
                                         place by inferred dates (--write persists)
  validate <file> [--hints] [--json]     report constraint issues (exit 1 on error)
  list <file> [--status open|done|cancelled] [--json] list tasks
  add <file> "<text>" [--start D --due D --created D --parent LOC] [--event] [--json]
  set <file> LOC [--text T --start D --due D --created D] [--json]
  close <file> LOC (--done D | --cancel) [--seed N] [--json]
  reopen <file> LOC [--json]             move an archived task back to the timeline
  rm <file> LOC [--recursive] [--json]   remove a task (or an event)
  serve <file> [--port N]                serve the web app backed by <file>
```

Dates are ISO `YYYY-MM-DD`. `LOC` is `@N` (1-based, as `list` prints), `#id`,
or case-insensitive text. `--status done` selects every closed task (done and
cancelled); `--status cancelled` narrows to cancelled only. `validate --hints`
and `format --order` are read-only; their JSON uses 0-based `line` values like
the other JSON commands.
