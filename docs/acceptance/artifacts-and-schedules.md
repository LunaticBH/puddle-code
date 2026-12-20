# Artifacts and schedules: acceptance

Status: the design is in [`docs/roadmap/artifacts-and-schedules.md`](../roadmap/artifacts-and-schedules.md). This is phase 4 of the continuity work. Written on 2026-12-20. Built so far: this record (A0), A17's discovery run, the A1 parser and the A2 navigator mode.

This document records what actually ships and how it was verified. Each work package updates its row, the automated coverage and the "Not tested" list in the same commit as its behaviour. Package names and dependencies follow section 10 of the roadmap.

## Status

| Package | Status | Waits for |
| --- | --- | --- |
| A0 Design and acceptance docs | done (2026-12-20), this document | nothing |
| A1 INDEX.md parser | done (2026-12-20), see "A1 INDEX.md parser (2026-12-20)" | A0 |
| A2 Artifacts navigator mode | done (2026-12-20), see "A2 Artifacts navigator mode (2026-12-20)" | A1 |
| A3 Artifact chat route | Not built | A0 |
| A4 Row action popover and publication history | Not built | A2, A3 |
| A5 Folder trust before huddle spawns | Not built | A3 |
| A6 Skip permissions on huddle spawns | Not built | A0 |
| A7 Unattended launch environment | Not built | A0 |
| A8 `stop-completed` cleanup | Not built | A0 |
| A9 Quiet dispatcher | Not built | A0 |
| A10 Reclaim settled huddle history | Not built | A8, A9, and the owner's recorded decision (open question 14) |
| A11 Latest run read | Not built | A0 |
| A12 Scheduled chat template and starter | Not built | A6, A8, and M0's result |
| A13 Schedule graph model | Not built | A12 |
| A14 Schedule dialogue and creation | Not built | A13 |
| A15 Schedules on the chat project home | Not built | A11, A14 |
| A16 Documentation pass | Not built | A1 to A15 |
| A17 Windows huddle owner discovery | done (2026-12-20), see "Huddle owner discovery (A17, 2026-12-20)" in [windows-native.md](windows-native.md) | nothing |
| A18 Huddle owner pipe proof on Windows | Not built | A17 |
| A19 Lift the Windows huddle refusal | Not built | A18 |
| A20a Huddle worker exit on Windows (split from A20 by A17) | Not built | A17 |
| A20 Worker termination on Windows (A20b after the A17 split) | Not built | A19 |
| A21 Restart, logoff and Fast Startup recovery on Windows | Not built | A19 |
| A22 Windows gate for the huddle suites schedules use | Not built | A18 to A21 as split (A20a and A20b), A23 and A24. Files join the gate as they pass |
| A23 Release metadata does not follow links on Windows | Not built | A17 |
| A24 Windows forms of the POSIX-only huddle tests | Not built | A17 |

## Manual acceptance script

The steps are those of section 11 of the roadmap, with its own ids. Section 11 has M5b between M5 and M6.

| Step | What it checks | Status |
| --- | --- | --- |
| M0 | Idle owner cost on Linux, before A12 | Not run |
| M1 | Versions | Not run |
| M2 | Create | Not run |
| M3 | The run | Not run |
| M4 | Finished run | Not run |
| M5 | Republish | Not run |
| M5b | Update in place | Not run |
| M6 | Pause and resume | Not run |
| M7 | Edit | Not run |
| M8 | Restart | Not run |
| M9 | Limit (optional) | Not run |
| M10 | Delete | Not run |
| M11 | Cost | Not run |

## Facts to confirm on a real Claude

The facts are those of section 12 of the roadmap, with its own ids.

| Fact | What it asks | Status |
| --- | --- | --- |
| F1 | A launch prompt given by Puddle counts as typed, so publishing needs no permission prompt | Open |
| F2 | Links use `https://claude.ai/code/artifact/<uuid>` on both accounts | Open |
| F3 | Account B cannot update A's artifact, and republishing from the local file gives a new link | Open |
| F4 | What the interactive ask observes when a turn ends at a usage limit, and so whether the execution succeeds or fails | Open |
| F5 | The trust dialogue appears for an untrusted account and not after a carry | Open |
| F6 | A Write to `artifacts/` prompts in default mode, and skip removes the prompt | Open |
| F7 | The interactive ask works on Windows through the node hook dispatcher | Open |
| F8 | Resume after a Puddle stop restores the chat on the same account and on the other one | Open |
| F9 | An idle huddle owner's memory and CPU on Windows, and whether focus reports from a terminal view count as human input | Open |
| F10 | A Windows owner's timer fires promptly after the laptop wakes from sleep | Open |
| F11 | A prompt submitted into the terminal by the huddle ask publishes without a permission prompt, in default mode and with skip on | Open |
| F12 | Whether the Windows registry `BootId` changes across a Fast Startup shutdown, and that it does not change across a sign-out | Open |
| F13 | Account B cannot read A's private artifact by its URL | Open |

## Automated coverage

A0 adds no code and no test. Its gate is the existing lint and token checks.

- A1: `packages/web/test/artifacts/index-parser.test.ts`, 34 tests. See "A1 INDEX.md parser (2026-12-20)" and "A1 review fixes (2026-12-20)".
- A2: `packages/web/test/artifacts/use-artifact-index.test.ts`, 14 tests, and the browser check `packages/web/test/dev/artifacts.mjs`, 7 cases, in `test:preview`. See "A2 Artifacts navigator mode (2026-12-20)" and "A2 review fixes (2026-12-20)".

## A1 INDEX.md parser (2026-12-20)

Built: a pure web parser for `artifacts/INDEX.md`. `packages/web/src/features/artifacts/index-parser.ts` finds the tables, reads the first one with Title and Link columns, applies the 2000-row bound and groups rows by local file. `packages/web/src/features/artifacts/index-cells.ts` splits a line into cells and reads the link and local file cells. Nothing imports the parser yet. A2 mounts it. No wire shape, route, migration or protocol minor changes.

What the tests prove, each against the parser's output:

- The seeded header with no rows gives a found table and no artifacts. An empty file and a file without a table give no table.
- Header aliases in another order and in any case are read, and each alias of each column maps to its column. A table with only Title and Link columns is read.
- An extra column is tolerated and appears only in the row's raw line.
- An escaped pipe and a pipe inside a code span stay in one cell. A pipe after an unclosed backtick splits. Rows without outer pipes are read.
- A short row and a long row are each reported with line, raw text, cell count and the reason "3 cells, the header has 4 columns: Title, Local file, Link, Publishing account". Valid rows around a malformed one keep their order.
- A second table with other headers is reported as not read with its line. A table before the index is reported and the index is still read. A second index table is reported as not read. A table inside a fenced code block is ignored. Separator rows in the body are skipped. A blank line ends the table.
- `[t](u)`, `<u>`, a bare link and a link in a code span read to the same artifact link. An artifact link opens its canonical address, anchor and case removed.
- A non-artifact link is marked and opens only when it is https. `http`, `javascript:` and prose open nothing.
- An empty link reads as not published.
- Two rows with an empty local file stay two artifacts, each blocked with "No local copy to publish from".
- A `.jsx` local file is blocked with "Claude Code publishes only HTML and Markdown files". `.html`, `.HTM` and `.md` are not.
- A row whose account ends in ` (Claude app)` and a row with a `claude.ai/artifact/<id>` link are each marked as a Claude app row. A `claude.ai/code/artifact/<uuid>` row is not.
- `..` paths that leave the project and absolute paths (POSIX, drive letter, drive-relative, UNC, home and URL scheme) are marked and blocked with "The local file is outside the project". A `..` that stays inside is resolved.
- Backslashes, `.` segments, doubled slashes and a wrapping code span are normalised.
- CRLF and a BOM are accepted, and line numbers are those of the file.
- 2001 rows give 2000 rows and one more. Malformed rows count toward the bound.
- Two rows sharing a file, one written with backslashes, form one artifact with the newest row last and current.

Run on 2026-12-20 at the A1 commit:

- Windows: the test file, 30 passed. `pnpm typecheck` and `pnpm lint` passed.
- Linux clone: the test file, 30 passed. `typecheck` and `lint` passed.

Not tested for A1: no browser check and no real Claude, as the package text says. No index written by a real Claude chat or by phase 3's continue was parsed, only fixtures shaped like them. Local files are grouped by exact path, so two rows naming one file in different letter case on Windows stay apart.

## A1 review fixes (2026-12-20)

A review of A1 found three gaps. Each fix has a test that failed before it.

- A header with Title and Link columns over a separator row with another cell count made the whole index vanish with nothing reported. The parser now reads it, judges rows by the header and reports the separator as a malformed row. Test: "reads an index whose separator row has another cell count and reports it" (failed first: no table). A second test shows a header without those columns over a mismatched separator is still skipped.
- A local file cell written as `[a.html](artifacts/a.html)` was read literally and blocked as not HTML. It is now read in the `[text](path)`, `[text](<path>)` and `<path>` forms, also inside a code span. Test: "reads a local file written as a Markdown or angle link" (failed first: the literal path).
- The BOM test could not fail. The new test "strips a BOM so a fence on the first line is still a fence" puts the BOM before a fence. With the strip removed by hand it failed with the fenced table reported as not read. With the strip back it passes.

Run on 2026-12-20 at the fix commit:

- Windows: the test file, 34 passed. `pnpm typecheck` and `pnpm lint` passed.
- Linux clone: the test file, 34 passed. `typecheck` and `lint` passed.

Not tested for the fixes: as for A1, no browser and no real Claude. A Markdown link destination is not percent-decoded, so `[a](my%20file.html)` names the file `my%20file.html`.

## A2 Artifacts navigator mode (2026-12-20)

Built: the Artifacts navigator mode in the desktop workspace. `packages/web/src/features/artifacts/use-artifact-index.ts` holds the read target, the index query, the mode offer and the turn-end listener. `ArtifactsNavigator.tsx` draws the rows. `artifacts-choice.ts` keeps the per-window choice. `index-key.ts` holds the index path and query key, so the file save can invalidate the read without importing the panel. `NavigatorSidebar.tsx` and `Workspace.tsx` show the mode, last in both trays, only where it is offered. `lib/queries/worktree-queries.ts` exports the tree query and the save mutation as functions, and a save of `artifacts/INDEX.md` invalidates the index. The UI preview gains a scenario, `src/dev/preview/artifacts.ts`, with a phase 3 shaped index. No wire shape, route, migration or protocol minor changes.

What the unit tests prove (`use-artifact-index.test.ts`, through a real QueryClient and its observers, with the transport mocked):

- A chat project offers the mode. Another project offers it only when the cached root listing holds an `artifacts` directory, read with a disabled observer. A listing without one, or with an `artifacts` file, does not. No request is made.
- A chat project reads through the nil session with its folder as root. Another project reads through the bound session. No session and no folder gives no target.
- Choosing Artifacts saves `files` when the snapshot held another mode, saves nothing when it held `files`, round-trips through `uiStateSnapshotSchema`, is remembered per project and is left by choosing another mode.
- The read happens once on mount, with the expected file route and root. A missing file (404) reads as no index. Another error is shown with its message. Neither is retried.
- Over 60 fake seconds nothing is read again, and the query has no interval.
- A status event reaching `waiting_input`, `exited` or `interrupted` for a project session reads once more. `running`, a repeat of the same end status, and sessions of another project read nothing.
- A save of `artifacts/INDEX.md` through the real save mutation, under the directory target or a session id, reads the index again. A save of another file does not.
- The desktop workspace's import graph reaches the mode, and PhoneWorkspace's does not reach it or `NavigatorSidebar`.

What the browser check proves (`test/dev/artifacts.mjs`, headless Chromium in WSL against the UI preview, no daemon):

- The icon shows in the chat project with no read of the index. Opening the mode reads it once and selects the icon.
- The sample code project, whose root has no `artifacts` folder, shows no icon.
- Line 12 (a short row) shows its line, its raw text and "2 cells, the header has 4 columns: Title, Local file, Link, Publishing account". Line 14 (another table) shows as not read.
- "Not published", "No local copy" and "Not an artifact link" rows read so. The republished artifact shows once, with the newest row's account.
- No element in the panel has a border.
- The title opens the newest link (window.open is recorded, nothing opens). A row with no link has no title button. The local file opens a tab.
- Idle for 30 s: zero file requests. A turn end after the index changed reads once and shows the new row.
- Screenshots in light and dark were looked at: five icons with Artifacts selected, rows as text with no boxes.

Run on 2026-12-20:

- Windows: `use-artifact-index.test.ts` 14 passed, with `index-parser.test.ts`, `workspace/ui-state.test.ts`, `dev/preview.test.ts`, `dev/project-memory-fixtures.test.ts`, `dev/past-chats-fixtures.test.ts`, `lib/navigation/editor-links.test.ts` and `lib/queries/worktree-queries.test.ts`: 8 files, 119 tests passed. `pnpm typecheck` and `pnpm lint` passed.
- Linux clone: the same 8 files passed. `typecheck` and `lint` passed.
- Browser, in WSL: `artifacts.mjs` all 6 cases passed. The kept checks `perf-focus.mjs`, `perf-dialogs.mjs`, `shutdown.mjs` and `perf-popups.mjs` passed. perf-popups medians (mount/settle ms): Settings 50/101, New agent 26/102, Layouts 12/99, host menu 17/94.

Not tested for A2: no real Claude and no daemon. M3 (the panel updates when a real turn writes INDEX.md) is Not run. The hooks were not mounted in a unit test, because the web tests have no DOM, so the glue in `useArtifactIndex` and `useArtifactsOffered` is covered only by the browser check. The narrow local layout's navigator overlay offers the mode too and was not checked in a browser. Account labels are shown as written and are not matched to profile accounts (D4 matching drives A4's popover). Earlier links and row actions are A4. A file deleted or renamed through the explorer does not refresh the index until the next focus or turn end.

## A2 review fixes (2026-12-20)

A review of A2 found two gaps in the tests. The code was right in both. Each new check was shown to fail with the behaviour broken by hand, then to pass with it restored.

- The test that a repeat of the same end status reads nothing could not fail. The repeat arrived while the second read was still running and joined it. The test now waits until the client has no fetch in flight before it sends the repeat. With the repeat check removed from `turnEndRefresher`, the three cases failed with 3 reads instead of 2. With it restored, all 14 tests pass.
- Only the unit test covered "none for another project", with a membership function written by hand. The preview gains `__previewArtifacts.otherTurnEnd(status)`, which ends a turn for a session of the sample project. The new browser case `other-project-turn-end` sends `waiting_input` and `exited` for it, waits 1 s and asserts no index read, then ends the chat's own turn and sees one read. With `Workspace.tsx` passing every project's sessions to the navigator, the case failed with 2 reads instead of 1.

Run on 2026-12-20 at the fix commits:

- Windows: `use-artifact-index.test.ts`, `index-parser.test.ts`, `dev/preview.test.ts`, `dev/project-memory-fixtures.test.ts` and `dev/past-chats-fixtures.test.ts`: 5 files, 78 tests passed. `pnpm typecheck` and `pnpm lint` passed.
- Linux clone: the same 5 files, 78 passed. `typecheck` and `lint` passed.
- Browser, in WSL: `artifacts.mjs` all 7 cases passed. `perf-focus.mjs`, `perf-dialogs.mjs`, `shutdown.mjs` and `perf-popups.mjs` passed. perf-popups medians (mount/settle ms): Settings 57/103, New agent 26/102, Layouts 12/98, host menu 18/94.

Not tested for the fixes: as for A2, no real Claude and no daemon. The other-project case uses one sample session and the preview's tab list, not a second chat project.

## Not tested

Before A1 nothing had been tested. Since A1 the parser has unit tests only (above). Since A2 the navigator mode has unit tests and a browser check against the UI preview (above). No step of the manual script has run and no fact has been checked on a real Claude.

2026-12-20, after A17: A17 ran the existing huddle owner, lifecycle, recovery, operations and workers suites once on Windows, with reruns of the files that timed out. It built nothing, so it adds no coverage. Its results are in "Huddle owner discovery (A17, 2026-12-20)" in [windows-native.md](windows-native.md). No live huddle owner connection, worker tree stop, reboot, sign-out or Fast Startup was exercised.
