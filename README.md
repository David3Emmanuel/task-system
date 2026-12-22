# Task-System

A deterministic, AI-friendly task format built on plain Markdown, with a
`tsk` command-line tool, a two-way-sync web UI, and a core library that keeps
them all consistent.

The idea: your task list **is** a Markdown file you can edit by hand. A strict,
predictable parser + formatter (`@task-system/core`) turns that file into a
structured model and back to canonical text, so a CLI, a GUI, and an AI agent
can all read and write the same source of truth without fighting over it.

```
- [ ] 🏁 Kickoff 📅 2026-03-02          <- event / milestone
- [ ] Research 🛫 2026-03-03 📅 2026-03-07
- [ ] Draft proposal
	- [ ] Outline                          <- nested subtask
- [x] Write spec 📅 2026-03-06 ✅ 2026-03-05

## Archive                               <- closed tasks live here

- [x] Set up repo ✅ 2026-03-01
- [-] Drop legacy importer                <- cancelled tasks are closed too
```

## Features

- **Deterministic format** — `format()` is idempotent; events partition the
  timeline and a task is clamped toward its own dates (minimal movement), undated
  tasks ride with the dated task above them, equal dates keep authored order; no
  wall-clock, injectable seeded RNG, so output is reproducible.
- **Tolerant parsing** — hand-edited files (and Obsidian Tasks syntax) parse
  without errors; unrecognized lines are preserved position-stable.
- **Structured model** — frontmatter, title, a nested timeline, and an archive,
  with four date fields (`🛫` start, `📅` due, `✅` done, `➕` created).
- **Exact archive round-trip** — `complete` / `cancel` / `unarchive` are inverse
  operations that restore a task to its original parent. `format`
  auto-archives any closed task still in the timeline (with reversible
  bookkeeping), so a closed task you never explicitly archived lands in the
  Archive canonically.
- **Cancelled tasks** — `- [-]` is a third, closed checkbox state. It archives
  like a done task (`cancel` / `unarchive`), keeps its own marker, and carries
  no completion date.
- **Parent date hints** — when a parent has only a start or only a due,
  `validate` reports the date its open subtasks imply; `validate --hints` narrows
  to those, and `format --order` previews the canonical file placed by them
  (`--write --order` persists that preview).
  Neither mode writes dates or the file, and `format` never adds them implicitly.
- **Recurring tasks** — a `🔁 every week` style rule (no wall-clock); completing
  one archives the finished occurrence and rolls the task forward to its next
  date (daily/weekly/monthly/yearly and `N` days/weeks/months/years).
- **Two surfaces** — a `tsk` CLI and a React SPA that both talk to the same
  core library.

## Project layout

This is an npm workspaces monorepo.

| Package | Description |
| --- | --- |
| [`@task-system/core`](packages/core) | Parser, formatter, validator, and operations. The single source of truth. |
| [`@task-system/cli`](packages/cli) | The `tsk` command-line tool. |
| [`@task-system/web`](apps/web) | React SPA demonstrating two-way sync between a task UI and raw Markdown. |

The format itself is documented in [`docs/format.md`](docs/format.md).

---

## Installation

### Run the CLI globally

Prerequisite: [Node.js](https://nodejs.org) 18+ and npm.

```bash
# from the repository root
npm install          # install workspace dependencies
npm run build        # compile core + cli (and web)
```

Then link the `tsk` binary into your global npm install so it works anywhere:

```bash
npm link @task-system/cli
# or, inside the cli package:
#   cd packages/cli && npm link
```

Verify it works:

```bash
tsk --help
```

> `npm link` points the global `tsk` at this checkout, so after you `git pull`
> you may want to re-run `npm run build` to refresh the compiled output.

### Use it locally without installing

From the repo root you can run the tool through the workspace without any global
install:

```bash
npm run cli -- list tasks.md
npm run cli -- close tasks.md "write spec" --done 2026-03-05
```

---

## CLI usage (`tsk`)

```
tsk <command> [file] [options]

  init                                 print an empty canonical document
  format <file> [--write [--order]|--check|--ast|--order] [--json]
                                       canonicalize, verify, dump the AST, or
                                       place by inferred dates (--write persists)
  validate <file> [--hints] [--json]   report constraint issues (exit 1 on error)
  list <file> [--status open|done|cancelled] [--json] list tasks
  add <file> "<text>" [--start D --due D --created D --parent LOC] [--event] [--json]
  set <file> LOC [--text T --start D --due D --created D] [--json]
  close <file> LOC (--done D | --cancel) [--seed N] [--json]
  reopen <file> LOC [--json]           move an archived task back to the timeline
  rm <file> LOC [--recursive] [--json] remove a task (or an event)
  serve <file> [--port N]              serve the web app backed by <file> (Ctrl+C to stop)
```

`LOC` is `@N` (1-based line, as `list` prints), `#id`, or case-insensitive text.

Quick tour:

```bash
# start a new task file from the canonical skeleton
tsk init > tasks.md

# add a task and a milestone
tsk add tasks.md "Write spec" --due 2026-03-06
tsk add tasks.md "Kickoff" --due 2026-03-02 --event

# nest a subtask under a parent (by text or by 1-based line)
tsk add tasks.md "Get course reps contact" --parent "Emperoid needs course forms"
tsk add tasks.md "Draft email" --parent @3

# see what the tool reads back
tsk list tasks.md
tsk validate tasks.md

# review missing parent dates
tsk validate tasks.md --hints

# preview the canonical file placed by inferred dates, without writing
tsk format tasks.md --order

# same placement, written to disk (dates are still not added)
tsk format tasks.md --write --order

# mark done -> moves the task into the Archive section
tsk close tasks.md "write spec" --done 2026-03-05

# cancel -> archives it as [-], with no completion date
tsk close tasks.md "write spec" --cancel

# reopen either a done or a cancelled task
tsk reopen tasks.md "write spec"

# normalize ordering in place
tsk format tasks.md --write
```

Details:

- **Locators** — one positional `LOC`: `@N` (1-based, as `list` prints), `#id`,
  or text (case-insensitive substring). A leading `@` or `#` is reserved.
- **Dates** — ISO `YYYY-MM-DD`. `close --done` requires an explicit date; the tool
  never guesses "today". `close --cancel` takes no date.
- **Closed** — `list --status done` includes cancelled tasks (both are closed);
  `--status cancelled` narrows to cancelled only, and `--status open` excludes both.
- **Parent dates** — `validate --hints` is read-only: it suggests a missing
  start/due from open subtasks. `format --order` uses those dates only to choose
  event sections and prints a canonical preview; add `--write` to persist that
  preview. Plain `format` never adds them and never moves a task because of them.
- **Mutating commands write back atomically** and print the new canonical text.
  Add `--json` for a `{ text, issues }` envelope.
- **Exit codes** — `0` success, `1` validation/soft failure, `2` usage error.
  `validate --hints` still exits 1 when the document has a blocking error.

---

## Web app

`@task-system/web` is a two-pane React demo: edit the Markdown on the right and
the task list updates live; click the list on the left and it writes back to the
Markdown. As a plain demo it persists to `localStorage`.

To run it **linked to a real file** (not localStorage), use `tsk serve`:

```bash
npm run build                        # build the web app (auto-builds if needed)
tsk serve tasks.md                   # serves the UI backed by tasks.md
tsk serve tasks.md --port 8080       # or a custom port (default 4173)
tsk serve tasks.md --format          # canonicalize (sort) the file before serving
```

It creates the file with an empty document if it doesn't exist (auto-building
the web app first if it's missing/stale), then serves the app at
`http://127.0.0.1:4173`. Every change saves back to the file (atomically,
debounced). If the file is edited elsewhere (e.g. in Obsidian) while the app is
open, the app detects the conflict and reloads rather than overwriting your
external edit.

The UI shows the file as authored (two-way sync). Use the **Format** button in
the top bar, or `tsk serve --format`, to canonicalize (sort) on demand.

For the dev server with hot reload (demo/localStorage only):

```bash
npm run dev          # http://localhost:5173
```

---

## Development

```bash
npm install          # install all workspace deps
npm run build        # type-check + build every package
npm test             # run the vitest suite
npm run format       # prettier --write .
```

The test suite covers the parser, formatter, operations, validation, ordering,
ids, and the CLI end-to-end.

---

## The format in one screen

A document has four regions: optional `---` frontmatter, an optional `# ` title,
a nested **timeline** (tasks and `🏁` events), and an optional trailing
`## Archive`. Checkbox states are `[ ]` open, `[x]` done, and `[-]` cancelled;
done and cancelled are closed and live in the archive. Four date fields are
recognized in emoji or `[field:: DATE]` form. Canonical nesting is one tab per
level; space-indented input is accepted and converted.
Events partition the timeline; each task is clamped toward the partition its own
dates allow (so it only moves when its position breaks its dates). Undated tasks
ride with the dated task above them, and a fully undated parent splits only when
its children land in different partitions.

See [`docs/format.md`](docs/format.md) for the full specification.

## License

See the `LICENSE` file (add one if you intend to publish this publicly).
