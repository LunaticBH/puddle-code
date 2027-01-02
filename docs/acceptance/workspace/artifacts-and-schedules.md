# Artifacts and schedules: acceptance

Renumbered on 2026-12-30: the fork application minors 37 to 109 became 47 to 119 (`docs/roadmap/upstream-merge.md` 2.1). Numbers written before that date were rewritten in place, so a build named in an earlier entry reported the old number, ten lower.

Read again from 2027-01-02: since the fork protocol counter (`docs/roadmap/fork-protocol-counter.md`), application 28.n for n from 47 to 120 reads as fork n. The text below keeps its numbers.

Status: the design is in [`docs/roadmap/artifacts-and-schedules.md`](../../roadmap/artifacts-and-schedules.md). This is phase 4 of the continuity work. Written on 2026-12-20. Built so far: this record (A0), A17's discovery run, the A1 parser, the A2 navigator mode, the A3 artifact chat route, the A4 row actions, A5's folder trust before huddle spawns, A6's skip permissions on huddle spawns, A7's unattended launch environment, A8's `stop-completed` cleanup and A9's quiet dispatcher.

This document records what actually ships and how it was verified. Each work package updates its row, the automated coverage and the "Not tested" list in the same commit as its behaviour. Package names and dependencies follow section 10 of the roadmap.

## Status

| Package | Status | Waits for |
| --- | --- | --- |
| A0 Design and acceptance docs | done (2026-12-20), this document | nothing |
| A1 INDEX.md parser | done (2026-12-20), see "A1 INDEX.md parser (2026-12-20)" | A0 |
| A2 Artifacts navigator mode | done (2026-12-20), see "A2 Artifacts navigator mode (2026-12-20)" | A1 |
| A3 Artifact chat route | done (2026-12-20), see "A3 Artifact chat route (2026-12-20)" | A0 |
| A4 Row action popover and publication history | done (2026-12-20), see "A4 Row action popover and publication history (2026-12-20)" | A2, A3 |
| A5 Folder trust before huddle spawns | done (2026-12-20), see "A5 Folder trust before huddle spawns (2026-12-20)" | A3 |
| A6 Skip permissions on huddle spawns | done (2026-12-21), see "A6 Skip permissions on huddle spawns (2026-12-21)" | A0 |
| A7 Unattended launch environment | done (2026-12-21), see "A7 Unattended launch environment (2026-12-21)" | A0 |
| A8 `stop-completed` cleanup | done (2026-12-21), see "A8 `stop-completed` cleanup (2026-12-21)" | A0 |
| A9 Quiet dispatcher | done (2026-12-21), see "A9 Quiet dispatcher (2026-12-21)" and "A9 review fixes (2026-12-21)" | A0 |
| A10 Reclaim settled huddle history | Not built | A8, A9, and the owner's recorded decision (open question 14) |
| A11 Latest run read | done (2026-12-21), see "A11 Latest run read (2026-12-21)" and "A11 review fixes (2026-12-21)" | A0 |
| A12 Scheduled chat template and starter | Not built | A6, A8, and M0's result |
| A13 Schedule graph model | Not built | A12 |
| A14 Schedule dialogue and creation | Not built | A13 |
| A15 Schedules on the chat project home | Not built | A11, A14 |
| A16 Documentation pass | Not built | A1 to A15 |
| A17 Windows huddle owner discovery | done (2026-12-20), see "Huddle owner discovery (A17, 2026-12-20)" in [windows-native.md](../host/windows-native.md) | nothing |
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
| F5 | The trust dialogue appears for an untrusted account and not after a carry | Open (A5 built on it, not checked) |
| F6 | A Write to `artifacts/` prompts in default mode, and skip removes the prompt | Open (A6 built on it, not checked) |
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
- A3: `packages/daemon/test/sessions/artifacts/chat.test.ts`, 34 tests (one POSIX only), `packages/daemon/test/agents/claude-code/artifacts.test.ts`, 8 tests, the style digest in `packages/daemon/test/agents/claude-code/chat-project.test.ts`, 5 schema tests in `packages/shared/test/artifacts.test.ts` and the connector guard `packages/connector/test/artifact-chat-policy.test.ts`, 2 tests. See "A3 Artifact chat route (2026-12-20)" and "A3 review fixes (2026-12-20)".

- A4: `packages/web/test/artifacts/artifact-actions.test.ts`, 24 tests, `packages/web/test/artifacts/row-sends.test.ts`, 5 tests, and 11 more cases in the browser check `packages/web/test/dev/artifacts.mjs`, 18 cases in all. See "A4 Row action popover and publication history (2026-12-20)" and "A4 review fixes (2026-12-20)".
- A5: `packages/daemon/test/huddle/operations/spawns/folder-trust.test.ts`, 26 tests, the pre-intent step in `packages/daemon/test/huddle/lifecycle/launch.test.ts` and `packages/shared/test/huddle/folder-trust.test.ts`, 3 tests. See "A5 Folder trust before huddle spawns (2026-12-20)" and "A5 review fixes (2026-12-20)".
- A6: `packages/daemon/test/huddle/operations/spawns/skip-permissions.test.ts`, 31 tests, and `packages/shared/test/huddle/skip-permissions.test.ts`, 7 tests. See "A6 Skip permissions on huddle spawns (2026-12-21)" and "A6 review fixes (2026-12-21)".
- A7: `packages/daemon/test/sessions/unattended-env.test.ts`, 17 tests. See "A7 Unattended launch environment (2026-12-21)" and "A7 review fixes (2026-12-21)".
- A8: `packages/daemon/test/huddle/operations/spawns/stop-completed.test.ts`, 18 tests (two POSIX only), and `packages/shared/test/huddle/completed-cleanup.test.ts`, 4 tests. See "A8 `stop-completed` cleanup (2026-12-21)".
- A9: `packages/daemon/test/huddle/operations/quiet-dispatch.test.ts`, 10 tests, one new case in `packages/daemon/test/huddle/operations/spawns/owner.test.ts` (outside the Windows gate, so run on Linux) and `packages/shared/test/huddle/quiet-paging.test.ts`, 3 tests. See "A9 Quiet dispatcher (2026-12-21)" and "A9 review fixes (2026-12-21)".
- A11: `packages/daemon/test/huddle/control/runs.test.ts`, 3 tests, and `packages/shared/test/huddle/runs.test.ts`, 3 tests. See "A11 Latest run read (2026-12-21)" and "A11 review fixes (2026-12-21)".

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

Later on 2026-12-20, the Linux check of the batch found that A2 left `test/lib/queries/focus-opt-ins.test.ts` failing. The index read opts in to focus reads, as the roadmap asks, but the "Focus opt-ins" list in `docs/acceptance/responsiveness.md` did not name it. The list now does, and the test passes. No code changed.

## A3 Artifact chat route (2026-12-20)

Built: `POST /api/projects/:id/artifacts/chats` (application 28.98), local and SSH only. The schemas `artifactChatSchema` and `artifactChatReplySchema`, the limits and the refusal reasons are in `packages/shared/src/api/artifacts.ts`, beside the link matcher. `packages/daemon/src/sessions/artifacts/chat.ts` composes the request, `file.ts` beside it checks the worktree and the file, `packages/daemon/src/sessions/migration/folder-trust-source.ts` picks the trust source and carries into an idle target, and `packages/daemon/src/http/routes/artifacts.ts` is the route. The adapter hook `artifactChatPrompt` is in `agents/adapter.ts`, and Claude Code's prompts are in `agents/claude-code/artifacts.ts`. New chat projects' assistant style gains the line "Re-read `artifacts/INDEX.md` just before editing it, and add new rows at the end of the table." No UI calls the route yet (A4).

What the tests prove (`chat.test.ts`, the daemon fixture with the fake agent, the real Claude prompt hook, a fake folder trust record in the account folder, a runtime launcher that starts nothing and an injected login clock):

- Each refusal leaves no session row, no create call, no launch and no carry: a file outside the worktree (`..`, `/etc/...`, `C:/...`, `a/../../b.html`), a worktree not registered for the project, a junction to a folder on the way, a file symbolic link (POSIX only), `.txt`, a folder, a missing file and a 17 MiB file. A file of exactly 16 MiB starts a chat.
- Another profile's account is refused with `foreign_account`, an adapter without the hook with `artifact_chat_unsupported`.
- `update`, `republish` and `save-live` without a link, or with a link that is not an artifact link, are refused with `invalid_artifact_link`. `update` and `save-live` with a Claude app link are refused, and `publish` with a link. `republish` from a Claude app link starts a chat.
- A logged-out account (`details.login` `logged_out`), a sign-in check that does not answer (`unanswered`) and a check that throws the adapter's launch error each refuse with 409 (`account_logged_out`, `account_logged_out`, `agent_launch_failed`), with a source account that could have carried, and the target's trust record unchanged.
- Trust is carried from the most recent accepted logged-in account. A newer account that did not accept and a still newer logged-out account are skipped, and an older accepted one is not chosen. The carry comes before `create`. A target that already trusts the folder carries nothing.
- No accepted source refuses with 409 `folder_trust_required` and the "Open a chat" message. A target with a running session refuses with the "in use" message, and nothing is written.
- Each mode creates one interactive session with the title per mode ("Publish: Weekly plan" and so on), `separate_branch` and `separate_worktree` false, the worktree joined, and a prompt that names the file. Publish, republish and update name the account label. Publish and republish say "end of the table". The republish prompt holds no link and no `claude.ai`. Update and save-live ask before saving over the local file, and save-live publishes nothing. A chat project's chat is created without `join_worktree`, as New chat does.
- Over HTTP, through the bearer and profile access middleware: a remote lease of the project's profile gets 403 and reaches nothing. A local lease gets 201 with the session, and a body with an unknown field gets 400.

`artifacts.test.ts` pins the prompt texts: the hook is the adapter's, every mode names the file and title, the index lines, no link in republish, and no em dash, semicolon, double quote, percent sign, exclamation mark or line break in any prompt. `chat-project.test.ts` pins the new style digest and phrase. The shared tests read every mode and refuse unknown fields, modes, bounds and control characters. The connector test refuses the path remotely.

Failing first: `chat.test.ts` failed on import before the modules existed. The style test failed on its new phrase, then on the old digest. The remote lease test and the connector test are guard tests: they pass on the default deny, with no change to `profile-access.ts` or `policy.ts`.

Run on 2026-12-20:

- Windows: `chat.test.ts` 21 passed and 1 skipped (the file symbolic link, which needs developer mode or an elevated token there). With `chat-projects-routes.test.ts`, `folder-trust.test.ts`, `launch-preflight.test.ts`, `project-memory-access.test.ts` and `history/archive/artifacts.test.ts`: 6 files, 103 passed, 1 skipped. `claude-code/artifacts.test.ts` and `chat-project.test.ts`: 14 passed. The shared project: 88 files, 767 passed, 17 skipped. The connector test: 2 passed. The web files that import the link matcher, `index-parser.test.ts` and `use-artifact-index.test.ts`: 48 passed. `pnpm typecheck` and `pnpm lint` passed.
- Linux clone: the 8 daemon files above, 118 passed. The shared project: 86 files passed and 3 skipped, 719 tests passed and 65 skipped. The connector test 2 passed, the two web files 48 passed. `typecheck` and `lint` passed.

Not tested for A3: no real Claude, so F1, F3 and F13 stay open and M5 and M5b are Not run. No browser, since no UI calls the route. The trust tests use a fake record, not Claude's own `.claude.json` hooks, which `folder-trust.test.ts` covers. The route is not reached through the full daemon (`daemon.ts` and `app.ts` wiring is checked by the type checker only). A Windows prompt past the command-line budget is refused by the shared preflight, which this package did not test again. A file changed between the check and Claude's read is read as it is then. Folder trust is decided by the stored logged-in flag of the source account, with no sign-in check on it.

## A3 review fixes (2026-12-20)

An independent review of A3 reported five findings. All five held and were fixed, each with a test that failed first. No protocol minor: 28.98 is unreleased, so its PROTOCOL.md entry was corrected in place. The roadmap has a dated "A3 review fixes" note under the package text.

- The update and save-live prompts held the link as written, and the matcher never checks the query or fragment. The prompt now holds only the canonical address built from the id, and the schema refuses a control character in `link`. Test: a link with an upper-case id, a trailing slash, a query with an encoded line break and a fragment holding a raw line break and an instruction reaches the prompt only as the canonical address, with no `Ignore`, `%`, `!` or line break. It failed first with the link as written in the prompt. The shared schema test refuses a line break and a tab in `link`, and failed first.
- The title was joined into the first message as a sentence. Claude Code's prompts now name it as "the index title" inside backticks, with its backticks removed. Test: a title holding an instruction and backticks stays inside one pair of backticks in every mode. It failed first. On a Windows host where the agent starts through cmd.exe, a first message holding `%`, `!` or `"` now refuses with 400 `artifact_prompt_unsafe` before anything is written (injected `throughCmd`, set from `startsThroughCmd` in daemon composition on Windows only). Tests: three titles and a label each refuse quietly, and the same title is accepted when the agent does not start through cmd.exe. The refusal test failed first.
- The requested worktree was resolved with `realpath` before matching. It must now be absolute, on Windows a drive path and never a share or device path, and is matched by spelling against the listed worktrees and their real paths. Tests: a relative path to the registered worktree is refused (failed first: it was accepted). Share, device and `.` paths are refused for `win32` before the worktrees are listed (failed first: `.` was resolved and listed). The listed path with a trailing separator is accepted.
- The create's write-free refusals came after the carry. A worktree on no branch (`detached_worktree`, or `chat_folder_off_branch` in a chat project), a chat project's other worktree, the free-space admission (new `SessionService.admitCreateStorage`, which `create` now uses too) and the Windows prompt budget measured on the text the create sends now come before it. Tests: a full volume for the repository, a detached code worktree and a detached chat folder each refuse with no carry and no create, and the route's preflight measures the same text as the create's. All four failed first with the carry or create made.
- The trust source search parsed each record with the 16 MiB cap. It now uses the adapter's `readWithin` at 4 MiB (`OWN_FOLDER_TRUST_MAX_BYTES`) when offered. Tests: a newer candidate past the cap is skipped for an older accepted one, `read` is never called and every capped read uses 4 MiB, and a target past the cap refuses with `no_source`. Both failed first.

Run on 2026-12-20, after the fixes:

- Windows: `chat.test.ts` 33 passed and 1 skipped (the file symbolic link, as before). With `claude-code/artifacts.test.ts`, `chat-project.test.ts`, `launch-preflight.test.ts` and `login-guard-refusal.test.ts`: 5 files, 73 passed, 1 skipped. `folder-trust.test.ts` 27 passed. The shared project: 88 files, 767 passed, 17 skipped. The connector test 2 passed. `pnpm typecheck`, `pnpm lint` and `pnpm build` passed.
- Linux clone: the 6 daemon files above, 101 passed. The shared project: 86 files passed and 3 skipped, 719 tests passed and 65 skipped. The connector test 2 passed. `typecheck`, `lint` and `build` passed.

Not tested for these fixes: the cmd.exe refusal runs with an injected answer, and `startsThroughCmd` against a real batch launcher is not run here. No share path was given to the real file system: the test shows the refusal comes before any listing, not that no network connection was tried. A worktree changed between the checks and the create can still refuse after the carry. No real Claude, so whether Claude reads the delimited title as data is not checked.

## A4 Row action popover and publication history (2026-12-20)

Built: row actions in the Artifacts navigator, using A3's route. No wire shape, route, migration or protocol minor changes. `packages/web/src/features/artifacts/artifact-actions.ts` holds the plan as pure functions: the publisher a row's label names, the default account, the action, Save the live page first, the blocked reason, the request body, Earlier links and whether a window offers actions. `queries.ts` sends the one request through a runner that posts at most once, and `useArtifactActionsOffered` hides the actions on a remote transport and below 28.98. `ArtifactActionPopover.tsx` is the popover body and `ArtifactRow.tsx` is one row, moved out of `ArtifactsNavigator.tsx`, with the action tray, the context menu and the Earlier links disclosure. `Workspace.tsx` passes the project, the cached accounts and sessions and its created-session opener through `NavigatorSidebar.tsx`. The UI preview scenario gains two accounts and an answer for the route.

What the unit tests prove (`artifact-actions.test.ts`, with the transport mocked and a real QueryClient):

- The account defaults to another logged-in account when the label names one account, even when the latest chat was on the publisher, and otherwise to the account of the project's newest chat. Another project's newer chat and a chat on a signed-out account do not count. With no chat it is the first account offered. Only logged-in Claude Code accounts are offered.
- Update in place on the publisher, with its line. Publish for a row with no link. Republish otherwise, with its line.
- Save the live page first is offered on a logged-in publisher, and not on a signed-out one or with no matched publisher.
- A Claude app row is never matched, by its ` (Claude app)` label even when an account has that exact label, or by its `claude.ai/artifact/<id>` link. It offers Republish, or Publish with no link, and never Save the live page first.
- A `.jsx` file shows "Claude Code publishes only HTML and Markdown files" and a row with no local file "No local copy to publish from", with no action. A link that is not an artifact link and a profile with no logged-in account each show a reason too.
- The request carries the canonical link (an upper-case id with a trailing slash and an anchor is sent canonical), no link for Publish, and the file name as title for an untitled row.
- Building the plan and the runner makes no request.
- The runner posts once to `/api/projects/:id/artifacts/chats`, answers null to a second send in flight and after, invalidates the session lists and hands the session to the opener once.
- A lost reply (a network error, a reply without the error envelope, a 500) shows "The request may have started a chat. Check the chat list.", invalidates the session lists and sends nothing more. A refusal with the envelope shows the daemon's message.
- No actions on a remote transport, on a host at 28.97 or with no version read.
- Earlier links lists the rows before the current one that hold a link, newest first.

Failing first: the file failed on import before the modules existed. Then, with the Claude app check removed from `artifactPublisher` and the once guard and the refusal test removed from the runner by hand, 5 tests failed (both Claude app cases, sends once, lost reply and the envelope case). Restored, all 20 pass.

What the browser check proves (`test/dev/artifacts.mjs`, headless Chromium in WSL against the UI preview, no daemon, `window.open` recorded):

- `popover-within-a-frame`: after a click on a selected row's action the popover is in the DOM at the next animation frame, and no request is made while it opens. It opens on `work` for a row `personal` published, reads Republish and offers Save the live page first on personal. Choosing personal reads Update in place without the offer. Nothing is sent.
- `keyboard-and-context-menu`: with the pointer away, Tab from the row's file reaches the action, which is shown (opacity 1), and Enter opens the popover reading Publish. Escape closes it. A right click on a row opens its menu, whose action opens the popover with the reason for a non-artifact link and no send button.
- `reasons`: the `.jsx` row and the row with no local copy show their reasons.
- `earlier-links`: the republished row's Earlier links is closed, holds the older link with its account, and opens it. A row with one link has no disclosure.
- `publish-sends-once-and-opens-the-chat`: Publish sends one request with mode `publish`, the file and no link, closes the popover and navigates to the new chat.
- `lost-reply`: a 502 without the envelope shows the "may have started" message, the button stays disabled and nothing is sent again.
- Screenshots of the popover in light and dark were looked at: the selected row has a fill and its action at the top right, the popover sits beside the row with the title, the file, the account select, the line with Save the live page first on personal, Cancel and Republish. Nothing in the panel draws a border.

Run on 2026-12-20:

- Windows: `artifact-actions.test.ts` 20 passed. With `index-parser.test.ts`, `use-artifact-index.test.ts`, `dev/preview.test.ts`, `dev/project-memory-fixtures.test.ts`, `dev/past-chats-fixtures.test.ts` and `lib/queries/focus-opt-ins.test.ts`: 7 files, 99 tests passed. `pnpm typecheck` and `pnpm lint` passed.
- Linux clone: the same 7 files, 99 passed. `typecheck` and `lint` passed.
- Browser, in WSL: `artifacts.mjs` all 13 cases passed. The kept checks `perf-focus.mjs`, `perf-dialogs.mjs`, `shutdown.mjs` and `perf-popups.mjs` passed. perf-popups medians (mount/settle ms): Settings 57/103, New agent 26/100, Layouts 14/98, host menu 24/101.

Not tested for A4: no real Claude and no daemon, so M5 and M5b are Not run and whether Claude does what each prompt asks is not checked. The popover was not mounted in a unit test, since the web tests have no DOM, so its glue is covered only by the browser check. A refusal reply from a real host and folder trust refusals were not shown in a browser. A row whose local file has a different letter case from another row's is its own artifact, as in A1. Earlier links lists only rows of the same local file, so an older link written with another file path is not folded.

## A4 review fixes (2026-12-20)

A review of A4 reported six findings. All six held and are fixed in commits `1d8d3049`, `f8925f2f`, `9508d183`, `b4d5062c`, `1ec0abb2` and `aeea57ac`. None changes a wire shape, a route or the protocol.

- Closing the popover mid-send lost the outcome and allowed a second send. The send now lives in `packages/web/src/features/artifacts/row-sends.ts`, keyed by project, folder and local file, not in the popover. While it is in flight Cancel is disabled and Escape and an outside click do not close the popover. If it closes anyway, the outcome shows as a toast and opening the row again shows the send in flight or its outcome with no new send. Closing a shown outcome makes the next send fresh. `row-sends.test.ts` (5 tests) proves the once guard across popovers, the toast only with no popover mounted, a refusal kept the same way, a started send cleared at once and rows kept apart. The browser case `closed-mid-send` holds the reply, closes the popover by leaving the mode, opens it again in flight, lets the reply be lost and checks one POST, the toast and the message on reopening.
- Rows were keyed and selected by line. They are now keyed and selected by `artifactKey`, the local file, or the line for a row with no local copy. The popover sends from the row as it was when it opened, and says the row changed when a refetch changes its title, file, link or label. Unit tests "keys an artifact by its local file" and "tells when the refetched row would send another request", and the browser case `refetch-keeps-the-popover`.
- A title over 160 characters, or a title or file holding a control character, is blocked with a plain reason, using `ARTIFACT_CHAT_LIMITS` and `hasArtifactChatControl`, now exported by shared beside the schema's own rule. Two unit tests.
- The selected row now takes the file tree's accent-following `bg-explorer-selection` fill and other rows the `bg-explorer-hover` fill. The browser case `selection-is-not-hover` compares the selected row with the token and with a hovered row in light and dark.
- The popover's account is worked out on every render, with the owner's pick kept as an override, and reads "Reading the accounts…" until they arrive. A unit test and the browser case `accounts-arrive-late`, which holds the accounts read.
- Review points: the browser check gains `narrow`, a 390-wide pass in light and dark. It showed the popover leaving the view beside the row, so on a narrow window the popover now opens below the row. Screenshots of the panel and the popover at 390 wide in both themes were looked at: the panel opens over the content from the collapsed rail, the selected row shows its action, and the popover sits below the row inside the view with the account select, the Republish line and both buttons. The unit test "makes no request when the plan is built" could not fail and is dropped. The browser case `popover-within-a-frame` is the proof. Its quiet wait now outlasts the 2 s debounce of the workspace state write, which opening the mode schedules and which the case had counted once.

Browser cases shown failing with the behaviour broken by hand, in three runs, each at its own assertion, then passing restored:

- Run 1: opening delayed 100 ms failed `popover-within-a-frame` ("not within a frame"). Another `.jsx` reason failed `reasons`. Earlier links on every row failed `earlier-links` at the one-link row. Not opening the new chat failed `publish-sends-once-and-opens-the-chat` at its URL wait. A Send button not disabled after an outcome failed `lost-reply` at its disabled check and `closed-mid-send` ("a second send was offered while in flight").
- Run 2: keys by line failed `refetch-keeps-the-popover` ("the refetch closed the popover"). The account frozen at open failed `accounts-arrive-late` at its wait for Publish, and `popover-within-a-frame` too, since the account pick did not apply. Closing allowed mid-send failed `closed-mid-send` ("Cancel mid-send"). The popover always beside the row failed `narrow` ("the popover leaves the view").
- Run 3: the action shown on neither the focused nor the selected row failed `keyboard-and-context-menu` ("the focused row hides its action") and every case that clicks an action with the pointer. `popover-within-a-frame` still passed, since it clicks through the page. Removing only the focus rule does not fail it, since focusing a row selects it. The hover fill on the selected row failed `selection-is-not-hover` ("the selected row does not use the selection token").

Run on 2026-12-20 at `aeea57ac`:

- Windows: `artifact-actions.test.ts`, `row-sends.test.ts`, `index-parser.test.ts`, `use-artifact-index.test.ts`, `dev/preview.test.ts`, `dev/project-memory-fixtures.test.ts`, `dev/past-chats-fixtures.test.ts` and `lib/queries/focus-opt-ins.test.ts`: 8 files, 108 tests passed. The shared project: 767 passed, 17 skipped. `pnpm typecheck` and `pnpm lint` passed.
- Linux clone: the same 8 files, 108 passed. The shared project: 719 passed, 65 skipped. `typecheck` and `lint` passed.
- Browser, in WSL: `artifacts.mjs` all 18 cases passed. `perf-focus.mjs`, `perf-dialogs.mjs`, `shutdown.mjs` and `perf-popups.mjs` passed. perf-popups medians (mount/settle ms): Settings 50/104, New agent 25/103, Layouts 12/100, host menu 18/94.

Not tested for the fixes: as for A4, no real Claude and no daemon, and the popover is not mounted in a unit test. The toast was checked by its text only. A popover closed by an outside click mid-send was not driven, only Escape and leaving the mode. The 390-wide pass uses the preview's narrow layout, not a phone.

## A5 Folder trust before huddle spawns (2026-12-20)

Built: application 28.99. Huddle Start and Apply check folder trust for every node that binds an account and a worktree, when the account's agent has folder trust hooks (`packages/daemon/src/huddle/execution/folder-trust.ts`). The check reads only, in the shared Start and Apply path after the bindings and the storage admission, and refuses with 409 `huddle_folder_trust_required`, `details` `{reason, account_id}`. The carry comes after every other refusal: just before Start's launch and before Apply publishes its revision. It uses A3's source rule through a new read-only `launchFolderTrust` in `sessions/migration/folder-trust-source.ts`, which `carryForLaunch` now calls before its write. At spawn time `HuddleAgentSpawns.spawn` reads only the spawn account's own answer through `ownFolderTrust` (the capped read) and fails the run before `create` when it is not accepted. The shared schema and feature constant are in `packages/shared/src/api/huddle/folder-trust.ts`.

What the tests prove (`folder-trust.test.ts`, a fake agent whose trust record is a JSON list in its Puddle-made config folder):

- Start and Apply, each: trust is carried from the most recently active accepted account, not an older accepted one, into the target for the node's canonical worktree, before the launch or the owner's Apply command. A target that already accepted carries nothing and goes on. No accepted account refuses with 409, the "Open a chat" message and `details` `{reason: "no_source", account_id}`, with no carry, no launch and no owner command. A target with a running session refuses with 409, the "in use" message and `reason: "busy"`, and its record is unchanged.
- A target that turns busy while Start waits on the runtime check is refused at the carry, with no carry and no launch.
- At spawn time: an accepted target reaches `create`, with no carry. A target that did not accept fails with "Folder trust for Personal is missing. Open the schedule and press Resume to record it.", even with an accepted source present: no `create`, no `carry`, no new session row, no spawn mapping, and `unused` reports a definite refusal. A config folder Puddle did not create fails the same way without being read. The read is the capped one, never the uncapped one. An agent with no folder trust hooks reaches `create` as before.
- The shared test reads both reasons with `account_id`, refuses a missing or invalid id and an unknown reason, drops an unknown key, and checks the 28.99 feature floor.

The Start and Apply tests use the real huddle execution fixture with its real definition service, stores and bindings, a launcher that stops at the launch, and owner controls whose inspect returns a capable owner and whose Apply stops there. So no huddle owner starts, which is why the file runs on Windows, where the real launcher refuses huddles until A19. The spawn tests use the real spawn store and a create that stops there.

Failing first: before the code, 10 of the 14 tests failed for the right reason (Start reached the launch and Apply the owner command with no carry or refusal, and the spawn reached `create`). The 4 that passed are the guards: a target that already accepted (Start and Apply), an accepted target at spawn time, and an agent without hooks. The shared test was written with its module and was not run before it existed.

Run on 2026-12-20:

- Windows: `folder-trust.test.ts` 14 passed, now in the Windows gate. `sessions/artifacts/chat.test.ts` and `sessions/migration/folder-trust.test.ts`: 60 passed, 1 skipped. The shared project: 89 files passed and 1 skipped, 770 passed and 17 skipped. `pnpm typecheck` and `pnpm lint` passed.
- Linux clone: `folder-trust.test.ts`, `huddle/control/resources.test.ts`, `operations/spawns/service.test.ts`, `sessions/artifacts/chat.test.ts` and `sessions/migration/folder-trust.test.ts`, 86 passed. The other importers of the spawn service fixture (`spawns/cleanup-dispatch`, `cleanup-handoff`, `dispatcher`, `owner`, `worker-roundtrip` and `operations/lifecycle/service`), 23 passed. The execution suites that go through Start and Apply (`control/execution`, `cli-execution`, `review`, `retained-history`, `retained-revision`, `readouts/execution`, `triggers/completions/execution` and `triggers/custom/execution`), 26 passed. The shared project: 87 files passed and 3 skipped, 722 passed and 65 skipped. `typecheck` and `lint` passed.

Not tested for A5: no real Claude, so F5 stays open. The trust record is a fake, not Claude's own `.claude.json` hooks, which `sessions/migration/folder-trust.test.ts` covers. No real huddle owner ran a spawn through the dispatcher with folder trust hooks, so the run's failure text is shown at the spawn service, not in huddle history. The daemon wiring in `daemon.ts` is checked by the type checker only. A node binding several accounts or worktrees is handled pair by pair, but only one pair was tested. A carry for a second pair can still be refused after a first pair was carried.

## A5 review fixes (2026-12-20)

An independent review raised four findings. All four held and are fixed.

- Headless spawns. The Spawn agent template (28.8) also spawns headless runs, and Claude Code's print mode skips the trust question. The folder trust hooks gain an optional `asksHeadless`, false for Claude, and a shared `folderTrustAsks` in `sessions/migration/folder-trust.ts`. A headless spawn of such an agent is not read, and Start and Apply skip a node whose `mode` parameter resolves to `headless`. A node with no `mode` parameter is still checked, since its script may spawn either way. That print mode skips the question is Claude Code's documented behaviour and was not checked on a binary.
- Untested promises. The no source and busy cases of Start and Apply now also assert that the launcher's runtime check (Start) or the owner inspect (Apply) never ran, that no revision was published and that no runtime folder exists for the owner. With the early check in the shared source path removed, 6 tests fail. Apply's carry test asserts the carry comes before the revision is published.
- Start's carry before the launcher's refusals. `HuddleLaunchOptions` gains `beforeIntent`, which `launchHuddleOwner` runs after its last refusal and just before `launch.json` and the prepared binding. Start passes its carry there. On Windows, where the launcher refuses huddles, nothing is carried.
- An adapter without the capped read. Start and Apply now refuse it with 409 `huddle_execution_unsupported`, since its spawns could never pass the capped read.

New and changed tests: `folder-trust.test.ts` has 26 tests (12 new: headless skipped and still checked at Start and Apply, an interactive node still checked, the missing capped read, a launcher refusal before its intent with no carry, and three spawn-time mode cases). The existing "reads the trust again after the waits" test now expects the launcher to be reached, since the carry refuses inside it. `huddle/lifecycle/launch.test.ts` asserts `beforeIntent` never runs on its four refusals and runs once before any binding row in the memory refusal case.

Failing first: 11 of the new or changed tests failed before the code, each for the reason it names. The first placement of `beforeIntent`, before activation preparation, failed the launch test's malformed activation case, so it moved to just before the intent.

Run on 2026-12-20:

- Windows: `folder-trust.test.ts`, `agents/claude-code/folder-trust.test.ts`, `agents/gemini-trust.test.ts`, `sessions/artifacts/chat.test.ts`, `sessions/migration/auto-continue.test.ts` and `sessions/migration/folder-trust.test.ts`, 187 passed and 1 skipped. `pnpm typecheck` and `pnpm lint` passed.
- Linux clone: `folder-trust.test.ts` and `huddle/lifecycle/launch.test.ts`, 30 passed. `huddle/recovery/automatic` and `reboot`, the Claude adapter and session folder trust tests, `sessions/artifacts/chat` and `auto-continue` with the two above, 182 tests before the move, all but the launch case passing. The execution suites (`control/cli-execution`, `execution`, `resources`, `retained-history`, `retained-revision`, `review`, `operations/lifecycle/service`, `recovery/darwin`), 26 passed and 1 skipped (darwin is macOS only). The spawn suites (`cleanup-dispatch`, `cleanup-handoff`, `dispatcher`, `owner`, `service`, `worker-roundtrip`) with `readouts/execution` and both trigger execution suites, 34 passed. `typecheck` and `lint` passed.

Not tested for the fixes: no real Claude, so neither the headless skip nor F5 was seen on a binary. `huddle/lifecycle/launch.test.ts` is not in the Windows gate, because the launcher refuses huddles there until A19. No real huddle owner ran a headless spawn through the dispatcher.

## A6 Skip permissions on huddle spawns (2026-12-21)

Built: application 28.100 and the optional huddle runtime capability `spawnOptions: 1`. A node parameter may use the new `permissions` editor, a boolean. `huddleResourceBindings` in `packages/daemon/src/huddle/execution/resources.ts` resolves it into a retained binding, `"true"` or `"false"`. When it is true, it checks every account the node binds with a new `skipRefusal` in `sessions/skip-permissions.ts`, the rule every launch uses through `skipPermitted`: the adapter's capability, the profile gate and the account's opt-in, in that order. The first that refuses answers 409 `huddle_skip_unavailable` with `details` `{reason, account_id}`. A node with no account answers `reason: "no_account"`. The check runs in the shared Start and Apply path, before anything is written, and again in admission after the storage wait. `requireHuddleFeatures` refuses a graph with the editor on a runtime without `spawnOptions: 1`. On the owner, `huddleBoundSpawn` admits `skip_permissions: true` only through a true `permissions` binding and adds `skipPermissions: true` to the private spawn request, which is absent otherwise. At spawn time `HuddleAgentSpawns` checks the three gates again before `create` and passes `skip_permissions: true` through the new `huddleSpawnCreateInput`. The spawn store records the mapping only when the created session's stored choice matches the request. A standalone puddlang programme refuses `skip_permissions: true` with 400 `skip_permissions_unsupported`. The shared schema and feature constant are in `packages/shared/src/api/huddle/skip-permissions.ts`. The authoring kit was regenerated, and its guide gained four lines.

What the tests prove (`skip-permissions.test.ts`):

- Start and Apply, each: a node with a true `permissions` parameter reaches the launch (Start) or the owner's Apply when all three gates are open. With the adapter, the profile gate or the account opt-in closed, each refuses with 409 `huddle_skip_unavailable`, its message and `details` `{reason, account_id}`, and the launcher's runtime check (Start) or the owner inspect (Apply), the launch, the owner command and the revision publication never ran, and no runtime folder exists. With all three closed, a node that leaves the parameter out or sets it false still reaches the launch or the owner's Apply, so omission keeps today's behaviour.
- The profile gate closed during Start's storage wait refuses Start.
- Apply to an owner without `spawnOptions` refuses a graph with the editor with `huddle_execution_unsupported` and never sends the owner command, and still applies a graph without it. `requireHuddleHostFeatures` refuses a release without the capability and accepts the current one.
- The owner: `skip_permissions: true` gives `skipPermissions: true` only with a true binding and throws with a false or missing one. Left out or false, the request equals today's request exactly.
- At spawn time: a skipping request reaches `SessionService.create` with `skip_permissions: true`. A request without it sends today's create input exactly, even with all gates closed. With any one gate closed, a skipping spawn fails with "Skipping permission questions is no longer allowed for Personal. Open the huddle and apply it again to review the setting." before `create`, with no session row and no spawn mapping, and `unused` reports a definite refusal. A created session whose stored choice differs from the request is not recorded.
- The run chat, on the full daemon fixture with the fake agent: the spawn's create input with skip true creates a session with `skip_permissions` true whose launch skips, and after a kill its resume launches with skip too. With the profile gate closed, `create` itself refuses with 400 `skip_permissions_denied` and no row.
- A standalone programme's spawn with `skip_permissions: true` is refused with 400 `skip_permissions_unsupported` and no session.

The shared test reads the editor value, the optional `skip_permissions`, a private request that keeps its shape unless it skips and refuses `skipPermissions: false`, the capability with older owners still supported, the refusal details and the 28.100 feature floor.

Failing first: with the source changes removed and only the tests present, 23 of the 25 daemon tests failed for the right reason. Start and Apply could not load a component with the `permissions` editor, the owner's component would not parse, the strict private request refused `skipPermissions`, `huddleSpawnCreateInput` did not exist, the launch accepted a release without the capability, and the standalone spawn went on to create a chat with the field dropped. The 2 that passed are guards: Apply of a graph without the editor on an older owner, and a spawn that leaves skip out. In the shared project all 6 new tests and the protocol test failed.

Run on 2026-12-21:

- Windows: `skip-permissions.test.ts` 25 passed, now in the Windows gate. With it, `spawns/folder-trust`, `state/activation`, `triggers/custom/state`, `filetree/controller`, `git/controller`, `intervals`, `schedules`, `puddlang/puddlang`, `sessions/skip-downgrade` and `http/migration-skip-downgrade-route`: 11 files, 108 passed. The shared project: 90 files passed and 1 skipped, 776 passed and 17 skipped. `pnpm typecheck` and `pnpm lint` passed.
- Linux clone: every file under `huddle/operations/spawns/` with `operations/lifecycle/service`, `puddlang/puddlang` and `sessions/skip-downgrade`, 18 files and 135 passed. The execution, readout, trigger, state, recovery and scheduler suites that import the changed modules (24 files), 111 passed. `sessions/launch-preflight`, `sessions/session-service` and `sessions/migration/`, 606 passed and 5 skipped. The shared project: 88 files passed and 3 skipped, 728 passed and 65 skipped. `typecheck`, `lint` and both generator checks passed.

Not tested for A6: no real Claude, so F6 stays open, and whether skip removes the prompt on a Write to `artifacts/` was not seen. The fake agent's launch shows the skip flag, not Claude's own `--dangerously-skip-permissions` handling. No real huddle owner ran a skipping spawn through the dispatcher, so the spawn-time failure text is shown at the spawn service, not in huddle history. The daemon wiring in `daemon.ts` is checked by the type checker only. Only one account per node was tested. The web is unchanged: by its code the inspector shows a `permissions` parameter with a boolean schema as its ordinary True and False choice, but no browser check ran. The testing kit generator is not deterministic on Windows (two runs give different chunk names), so the kit was generated in the Linux clone.

## A6 review fixes (2026-12-21)

An independent review raised three findings. All three held and were fixed.

- `supportsHuddleRuntime` accepted `spawnOptions: 1` without `spawns: 1`, which PROTOCOL.md does not allow. It now requires `spawns: 1`, the way `lifecycle` does. A new shared case refuses current capabilities with `spawns` and `lifecycle` removed, and accepts the same set without `spawnOptions`. It failed before the fix. Three test fixtures that model an owner from before spawns (`shared/test/huddle/operations.test.ts`, `daemon/test/helpers/huddle/agent-owner.ts` and `spawn-owner.ts`) now drop `spawnOptions` too, since such an owner never advertised it.
- The documented `no_account` refusal had no test. Start and Apply now each run a node with a true `permissions` parameter and no `account` parameter. Each answers 409 `huddle_skip_unavailable` with `details` `{reason: "no_account"}` and no `account_id`, and nothing is launched, sent or published. The code was already right, so these passed at once. With the `no_account` line removed from `resources.ts` both failed, reaching the launch and the owner's Apply.
- The host's spawn authority did not check the skip opt-in itself. `validateHuddleSpawn` now accepts `skipPermissions: true` only from an owner with `spawnOptions: 1` and for a retained component that declares a `permissions` parameter. Four new cases: a capable owner and a declaring node pass, an owner without the capability and a node without the parameter are refused, and a spawn that does not skip still passes on an older owner with an undeclaring node. The two refusals failed before the fix.

Run on 2026-12-21:

- Windows: `skip-permissions.test.ts` and `spawns/folder-trust.test.ts`, 57 passed. The shared project: 90 files passed and 1 skipped, 777 passed and 17 skipped. `pnpm typecheck` and `pnpm lint` passed.
- Linux clone: `typecheck` and `lint` passed. The shared project: 88 files passed and 3 skipped, 729 passed and 65 skipped. Every file under `huddle/operations/spawns/` with `operations/dispatcher`, `owner-mailbox`, `two-agents`, `agent-turns` and `lifecycle/graph`: 20 files, 139 passed and 2 failed. The 2 were `dispatcher` and `owner-mailbox` timing out in the fixture's 10 second owner adoption wait while 20 files with real owners ran at once. A rerun of the two failed a different `owner-mailbox` test the same way. Each file alone then passed, 6 and 5 tests.

Not tested for the fixes: no real owner sent a skipping spawn through the dispatcher, so the new authority check ran as a unit only.

## A7 Unattended launch environment (2026-12-21)

Built: migration 059 adds `sessions.unattended`, never on the wire. `HuddleAgentSpawns.spawn` creates each chat with it set, through a private fifth argument of `SessionService.create`. Adapters gain an optional `unattendedEnv()`, and Claude Code's returns `CLAUDE_CODE_ARTIFACT_AUTO_OPEN=0`. While the mark is set, `launchAgent` puts those values into the launch command's env, read inside the launcher's command callback, which has no await before its intent. That covers the spawn's launch and every later launch through `resumeSpawn`: an auto-continue switch or continue, a boot auto-resume, a runtime restart and a huddle lifecycle resume. The owner merges the command env below the adapter's `env()`, as every independent owner already does, so no runtime change. The owner's own input ends the mark for good: `observeInput` clears it on his first input to the agent terminal that `ownerTyped` counts, before the gateway forwards it, and `answerPrompt` clears it with a permission answer. The Resume route now passes `byOwner: true`. That launch goes without the values and clears the mark beside the kept continue message, after every refusal and just before durable intent. No wire change, no protocol minor and no runtime capability.

What the tests prove (`unattended-env.test.ts`, the daemon fixture with the fake agent carrying Claude's own hook and a launcher that records each launch command and runs its intent step):

- The store: the mark is off for an ordinary row and on for an unattended one, the session shape does not carry it, it follows `adoptRuntimeState`, and clearing says whether it was set.
- Migration 059: a schema 58 database migrates to the current version, its session reads as attended and its session shape is unchanged.
- A huddle spawn, through the real spawn service stopped at `create`, asks for `{ unattended: true }`. The same create call on the real session service stores the mark, and its launch command env is exactly `CLAUDE_CODE_ARTIFACT_AUTO_OPEN=0`.
- A run chat moved to another account by `migrate` with auto-continue's own options carries it, and so does `resume(id)`, the call the boot loop makes. Both keep the mark.
- An owner Resume launches with an empty command env, the mark is already cleared at its intent step, and a later `resume(id)` no longer carries it. An owner Resume the launcher refuses before intent keeps the mark.
- The Resume route calls `resume` with `{ continuePending: true, byOwner: true }`.
- A focus report and a colour reply to the agent terminal, and a line typed in an extra shell, leave the mark. One keystroke to the agent terminal clears it, and the next resume carries nothing. A permission answer through `answerPrompt` clears it.
- An ordinary chat carries nothing when created, resumed or resumed by the owner.
- A fake owner process (the real owner fixture with the runtime test adapter), launched with the command env the service built for a run chat, gives its agent terminal the variable: the terminal prints `auto-open-[0]`. On Windows the agent terminal is Node's REPL and the line goes through `fixtureLine`.
- Claude Code's hook returns the variable, and it survives `deleteEnvNames` with each shipped adapter's `unsetEnv` on Linux, macOS and Windows rules. The check itself catches an exact name, a `CLAUDE*` prefix and a lower-case Windows prefix, and POSIX prefixes stay exact.

Changed tests: `test/db/agent-mode-migration.test.ts`, `default-base-migration.test.ts` and `huddle-migration.test.ts` list every column later migrations add to `sessions`. Each gained `unattended: 0`. They failed on Linux without it, with one column too many.

Failing first: with only the test present, all 14 tests then in the file failed. 11 failed because the store had no `unattended` method, which the recording launcher reads, so the ordinary chat guard and the owner process test failed there too, not on their own assertion. The spawn test failed on its `create` call having no options, the route test on the missing `byOwner`, and the three hook tests on the missing hook. The migration test was written with the code and was not run before it.

Run on 2026-12-21:

- Windows: `unattended-env.test.ts` 15 passed, now in the Windows gate. With it the route, spawn, session and database files in the gate that import the changed modules (`http/migration-folder-trust-route`, `migration-skip-downgrade-route`, `session-transcript-bytes`, `spawns/folder-trust`, `spawns/skip-permissions`, `db/db`, `db/sessions-recent`, `sessions/account-env-runtime`, `launch-preflight`, `migration/switch-permissions`, `migration/owner-activity`, `prompt-answer-service`, `skip-downgrade`, `snapshot-launch`, `unstarted-resume`): 16 files, 194 passed. `sessions/session-service`, `network/ports` and `http/worktree-git-routes`: 113 passed and 2 skipped. Every file under `test/db`: 12 files, 42 passed, so `db/huddle-migration.test.ts` joins the gate. `pnpm typecheck` and `pnpm lint` passed.
- Linux clone: `unattended-env.test.ts` 15 passed. Every file under `huddle/operations/spawns/` with `operations/lifecycle/service`: 16 files, 125 passed. The session route tests, `network/ports`, `test/db` and `sessions/runtime`: 27 files, 170 passed, 2 skipped and the 3 column-list failures above, fixed. Then `test/db`, `huddle/control/authoring`, `runtime/ownership/store` and `updates/continuity/historical-first-upgrade`: 14 files passed and 1 skipped by its own guard, 78 passed and 2 skipped. `sessions/migration/` with `launch-preflight`, `session-service`, `skip-downgrade`, `account-env-runtime`, `prompt-answer-service`, `unstarted-resume`, `snapshot-launch` and `launch-options`: 40 files, 642 passed and 5 skipped. Every file under `agents/claude-code/`: 24 files passed and 1 skipped, 648 passed and 12 skipped. `typecheck` and `lint` passed.

Not tested for A7: no real Claude, so M4 stays Not run and whether `CLAUDE_CODE_ARTIFACT_AUTO_OPEN=0` stops the browser was not seen on a binary. No real huddle owner ran a spawn through the dispatcher. The boot loop in `daemon.ts` and the `AutoContinue` coordinator were not run: the tests make the calls they make. `continueOnSource`, a runtime restart and a huddle lifecycle resume carry the mark by the code and were not tested. The gateway's call into `observeInput` is wired in `daemon.ts` and checked by the type checker only. The owner process test wrote the service's command env into a fixture launch, not through the real launcher. No Windows e2e ran, since no archive was rebuilt. The legacy backend does not add the values, by design.

## A7 review fixes (2026-12-21)

An independent review raised two findings. Both held and were fixed.

- A failed write that clears the mark threw out of `observeInput`, so the gateway sent an error and never forwarded the keystroke, and every later keystroke did the same while the disk stayed full. `answerPrompt` refused the answer the same way. Both now go through one `SessionService.clearUnattended`, which catches the error and logs only its name. A new test stubs the store's clear to throw a `SqliteError`: the keystroke does not throw, the answer is sent, the warning names the error but not its message, the mark stays, and the next keystroke clears it. It failed before the fix with the thrown `SqliteError`.
- Nothing tested the gateway's path into `observeInput`. The closure in `daemon.ts` is now `ownerInputHandler` in `sessions/owner-input.ts`, which the daemon uses. A new test drives one keystroke through a real `WsGateway` wired with it to the real session service, and checks that the mark is already cleared when the fake terminal receives the write, and cleared after. The wiring was already right, so it passed at once. It guards against a later change that moves the call after forwarding or drops it.

Run on 2026-12-21:

- Windows: `unattended-env.test.ts` 17 passed. With `ws/owner-input`, `sessions/prompt-answer-service`, `sessions/snapshot-launch`, `http/session-prompt-answer-route` and `runtime/controller/prompt-answer`, the files that call the changed paths: 6 files, 54 passed. The last two were not in the Windows gate and now are. `pnpm typecheck` and `pnpm lint` passed.
- Linux clone: the same 6 files, 54 passed. `typecheck` and `lint` passed.

The first version of the new failed-clear test created its chat through `create` on the legacy backend, which started a fake agent that the test left running. The process guard stopped it and reported it. The test now stores the row without a launch, and the reruns left nothing.

Not tested for the fixes: no real disk filled, the store's write was stubbed. The gateway test used a legacy terminal path with a fake PTY, not an independent owner's view.

## A8 `stop-completed` cleanup (2026-12-21)

Built: the huddle cleanup policy `stop-completed`, application 28.101 and runtime capability `completedCleanup: 1`. The owner requests cleanup only when an execution completes, in the same ledger transaction (`HuddleLedger.complete`, called by the scheduler). A failed, timed out, interrupted or stopped execution releases its agents. The spawn page marks such operations with `policy: "stop-completed"`. The host's `HuddleAgentSpawns.finishCompleted` waits at most 30 s until the agent's attention is claimed for delivery, then with nothing awaited releases a chat the owner took over (its A7 unattended mark is gone) or one that automatic continue still has a limit of to decide or a switch of under way. The release goes to the owner as `spawn-cleanup-release`. Otherwise it stops the exact runtime through the existing `cancel` and marks the mapping `completed_stop` (migration 060). That stop does not hide the limit or withdraw a pending second decision, and the second decision waits while it is under way. Start, Apply and owner admission refuse the policy without the capability, and the dispatcher refuses a policy mark from an owner without it.

What the tests prove (`stop-completed.test.ts`):

- Owner, on a real ledger with the spawn mailbox: a completed run's spawn is pending cleanup with the policy mark, also after the ledger reopens. Under `stop-owned` a completed run keeps its spawn retained and unmarked, as before.
- A failure, a timeout (the deadline's own reason) and an interrupt each release the spawn, and no cleanup is left pending.
- A halt through the real scheduler releases the spawns of every running execution.
- The host's release works only on a completed run under the policy: it resolves the cleanup wait, repeats as a no-op and survives a reopen. A `stop-owned` failure's pending cleanup refuses it.
- `requireHuddleFeatures` refuses the policy without `completedCleanup`.
- Host, on a real database with a huddle owner, a spawned chat bound to its runtime and a fake stop that ends the runtime as the reconciler records it: with no notification due the stop comes once, after exactly the 30 s bound on a fake clock, and the mapping reads `stop_requested`, `stop_attempted` and `completed_stop`. A second look only observes.
- With the real `RuntimeNotifications`, the attention is delivered on the third poll and the stop comes after it, well inside the bound.
- A replacement runtime of the same chat is not stopped and gets no stop request.
- A chat whose unattended mark was cleared is released with no stop.
- With an undecided limit the cleanup skips the stop and returns released. The real `AutoContinue` coordinator then moves the chat to the other account, recorded as switched.
- With a capacity refusal and a stored second decision, the stop goes ahead and the chat exits with an extra shell exit recorded. The entry stays pending, no withdrawn notice is sent and the chat still shows its limit. At the fake reset the second decision relaunches the exited chat on its source.
- While such a stop is asked for and the agent has not exited, the reset leaves the entry pending and does nothing.
- `cleanupHuddleSpawn` sends `spawn-cleanup-release` for a released result and no stop.
- POSIX only, with a real owner, worker and agent through the dispatcher: a completed run's agent is stopped and confirmed, and a timed out run's agent stays running with its cleanup released. Huddle owners are refused on Windows until A19.

`completed-cleanup.test.ts` covers the feature floor, the enum and its default, the capability rule (only with `spawns: 1`) and the release request and reply schemas.

Changed tests: `packages/shared/test/api.test.ts` names 28.101. `shared/test/huddle/operations.test.ts`, `shared/test/huddle/skip-permissions.test.ts` and the helpers `spawn-owner.ts` and `agent-owner.ts` build owner capability sets without `spawns`. Each now also drops `completedCleanup`, which needs `spawns`, so the set stays the one each test meant. `spawn-mailbox.ts` takes an optional edit of the graph, and `spawn-service.ts` passes the new host reads with a 500 ms wait.

Failing first: with the tests present and the source changes set aside, the shared file failed all 4 tests, and the daemon file failed to load because `spawns/completed.ts` did not exist.

Run on 2026-12-21:

- Windows: `stop-completed.test.ts` 16 passed and 2 skipped, now in the Windows gate. With it the gate files that import the changed modules (`spawns/folder-trust`, `spawns/skip-permissions`, the auto-continue, redecision, owner activity and manual continue tests, the notification and limit controller tests and the session and huddle database tests): 20 files, 347 passed, 2 skipped. `@puddle/shared`: 91 files, 781 passed. `typecheck` and `lint` passed.
- Linux clone: every file under `huddle/operations/`, `huddle/execution/`, `huddle/lifecycle/`, `sessions/migration/` and `test/db`, with the interval, schedule, binding, notification, limit and prompt answer tests: 84 files, 869 passed, 5 skipped. Four tests in `operations/dispatcher.test.ts` and `operations/owner-mailbox.test.ts` timed out waiting for owner adoption in that run. Both files passed alone and together after it. `typecheck`, `lint` and `build` passed, and both huddle generator checks pass after the testing kit was regenerated there.

Not tested for A8: no real Claude, so M4, M9, F4 and F8 stay Not run. No real idle notification from a real agent was seen before a stop, and the real-owner tests use the fake headless agent, which raises none. The real-owner tests did not cover a limit or a taken-over chat. The web inspector still offers two policies, so the policy is set in `huddle.json` only. Windows ran no huddle owner, by design until A19.

### A8 review fixes (2026-12-21)

A review raised three points. All three held, and each is settled in its own commit. The plan's "A8 review" note records the choices.

- The exclusion of a runtime whose spawn mapping has a stop requested, in automatic continue's eligible limits, had no test. `stop-completed.test.ts` now commits the mapping's stop request, under `stop-completed` and under `stop-owned`, before any runtime stop request exists, then observes a limit. `pending` leaves it out, `isPending` and `cleanupHold` are false, and a coordinator pass calls neither target selection nor the migration and records no decision. Failing first: with the exclusion line removed from `auto-continue.ts`, both cases failed on `pending()` listing the limit. The rule covering `stop-owned` is deliberate and now stated in SPEC.
- With automatic continue off a limited chat of a completed run is stopped, but the user docs said it stays live. The code is kept, since nothing would ever decide the limit, and SPEC, CHANGELOG and `docs/huddle.md` now say "while automatic continue is on". A new case pins it: with the setting off the stop goes ahead and the session's `limit_reached_at` still reads the limit. It passed before and after, as it documents existing behaviour.
- The inspector showed an empty cleanup field and the wrong help text for a graph with `stop-completed` set in source. `inspector/settings/cleanup-policy.ts` now lists it as a disabled option and picks the help text by policy. `packages/web/test/huddle/cleanup-policy.test.ts`, 3 tests, failed first because the module did not exist.

Run on 2026-12-21:

- Windows: `stop-completed.test.ts` 19 passed and 2 skipped. `cleanup-policy.test.ts` 3 passed. `typecheck` and `lint` passed.
- Linux clone: `stop-completed.test.ts` 21 passed. `cleanup-policy.test.ts` 3 passed. `typecheck` and `lint` passed.
- Browser, headless in WSL: `perf-popups.mjs` passed, medians mount/settle in ms Settings 52/104, New agent 25/101, Layouts 11/99, host menu 19/94.

Not tested for the review fixes: the inspector's disabled option was not seen in a browser, since the UI preview has no huddle with this policy. Only its option list and help text are unit tested.

## A9 Quiet dispatcher (2026-12-21)

Built: application 28.102 and the optional huddle capability `quietPaging: 1`, advertised by default with no dependency. The private `operation-page`, `spawn-page` and `lifecycle-page` requests take an optional `unsettled: true`. A capable owner then returns only prepared, dispatched or unknown operations, and on the spawn lane also spawns whose cleanup is pending. `runtime/huddle/operations/unsettled.ts` reads them through the ledger's existing `records_state` index (the query plan was checked), so settled rows are never read. The owner and the daemon's client both refuse the flag without the capability. The dispatcher in `huddle/operations/dispatch/service.ts` sends the flag to capable owners. It reads the full ask lane on the first sweep after attach, after a maintenance release and after an ask asks for a re-read (a lost settlement), because completed asks may still need acknowledgement. A project change wakes an owner only when its last sweep left open work, a task is running or its observation version moved since that sweep began. Owners without the capability keep the earlier full sweeps.

Sweeps still start at cursor 0. A row keeps its ordinal when a later write changes it, so a cleanup that turns pending after the cursor passed its row would otherwise be missed. Within a sweep the cursor resumes across scans and project changes. The roadmap's deviation note records this.

What the tests prove (`quiet-dispatch.test.ts`, a fake owner and fake host services under fake timers, plus two real-ledger cases):

- An owner with 500 settled operations (250 asks, 250 spawns) gets its one full ask sweep at attach, which acknowledges the 250 asks. A later project change with its observation version unchanged causes no page call.
- An ordinary chat event in the same project causes no owner page call for an idle owner.
- A new operation, shown by a moved observation version, causes exactly one scan: four quiet pages, one per lane pass.
- With 80 unknown asks the first scan asks pages after 0, 16, 32 and 48. The four-pass budget schedules the next scan, which resumes at 64 and 80. A project change in between does not reset the cursor to 0.
- A spawn whose cleanup turns pending after the sweep passed its row is still dispatched: it is cancelled once and settled once with `spawn-cleanup-settle`.
- An owner without the capability keeps full sweeps from cursor 0, with no `unsettled` field, 17 ask and 17 spawn pages, and 500 acknowledgements.
- On a real ledger, the spawn quiet page leaves out a settled spawn, returns dispatched and prepared ones, and after an interrupt returns a settled spawn whose cleanup turned pending. The ask quiet page returns dispatched and prepared asks and leaves out a failed one.

`spawns/owner.test.ts` gains one case with a real owner: it serves quiet pages of unsettled spawns, the client refuses the flag for an owner without the capability, and the owner itself refuses it when the client check is bypassed. That file is outside the Windows gate, since huddle owners are refused on Windows until A19, so it ran on Linux. `quiet-paging.test.ts` covers the protocol version, the capability rule and the flag (true accepted, false refused, refused on `records`).

Changed tests: `packages/shared/test/api.test.ts` names 28.102. The helper `spawn-owner.ts` takes an optional edit of the capability set. `quiet-dispatch.test.ts` joins the Windows gate. The testing kit was regenerated in the Linux clone, since the generator writes backslash chunk paths on Windows.

Failing first: before the source changes, `quiet-dispatch.test.ts` failed 6 of 8 tests, the four dispatcher cases on page counts or the missing `unsettled` field and both real-ledger cases on three ids returned instead of two. The cleanup-pending dispatch and the no-capability sweep passed, as they guard behaviour that must stay. `quiet-paging.test.ts` failed all 3 tests with the shared source changes set aside.

Run on 2026-12-21:

- Windows: `quiet-dispatch.test.ts` 8 passed. With it the gate files that import the changed modules (execution events, feedback, inputs, routing, spawn skip permissions, `stop-completed`, the activation, inbox, invocation, operation, reader, revision, custom trigger, interval and schedule state tests and the Windows huddle lifecycle test): 18 files, 154 passed, 2 skipped. `@puddle/shared`: 92 files, 784 passed, 17 skipped. `typecheck` and `lint` passed, and the huddle types check passed.
- Linux clone: all 25 files under `huddle/operations/` passed except one timeout in `operations/dispatcher.test.ts` waiting for owner adoption, the flake A8 also saw. That file passed alone, 6 tests. 36 more files that import the changed modules (execution, integrations, owner process, readouts, recovery, state, triggers, workers, completions and the Windows owner tests): 34 passed and 2 skipped, 181 tests passed, 5 skipped. `@puddle/shared`: 90 files, 736 passed, 65 skipped. `typecheck`, `lint` and `build` passed, and both huddle generator checks pass.

Not tested for A9: no live daemon measured the work before and after, so "flat" is shown by page counts against fakes and the query plan, not by timing. No real Claude. Windows ran no real huddle owner, by design until A19. An owner with more than 256 open operations at once was not tested. Its quiet page then reads open rows 256 at a time and serves a pending cleanup past them on a later page.

### A9 review fixes (2026-12-21)

An independent review of A9 reported two findings. Both held and were fixed. No wire change and no protocol minor.

- A failed acknowledgement of a completed ask was not retried. On a quiet owner only the full sweep after attach, a maintenance release or a lost settlement reads completed asks. When the early `turns.acknowledge` threw while the daemon stayed connected (a busy database, a moment's failed check), nothing asked for another full read. The host result then stayed unconsumed until a reconnect. Now `dispatch/turns.ts` reports the failure and `dispatch/service.ts` marks the next sweep full and the task open. The next owner or project change then retries it. It is not retried at once, so a lasting refusal cannot loop. Test: `quiet-dispatch.test.ts` "retries a failed acknowledgement of a completed ask after %s", run for a project change and an owner change. The first acknowledgement throws at attach. Without a change no retry follows. After the change the sweep reads every ask from cursor 0 and the acknowledgement succeeds, and a later project change is quiet again. Before the fix both cases failed: the second attempt never came (1 attempt, 2 expected).
- The record said a project change woke the second scan of the 80-ask test. The four-pass budget schedules it. The line above now says so.

Run on 2026-12-21:

- Windows: `quiet-dispatch.test.ts` and `spawns/stop-completed.test.ts`, 2 files, 29 passed and 2 skipped. `typecheck` and `lint` passed.
- Linux clone: the 12 files that import the dispatcher or its spawn helper (`quiet-dispatch`, `dispatcher`, `two-agents`, `lifecycle/graph` and the spawn `dispatcher`, `cleanup-handoff`, `cleanup-dispatch`, `cleanup-admission`, `feedback`, `retention`, `stop-completed` and `template` tests): 11 passed. `dispatcher.test.ts` timed out twice waiting for owner adoption, the flake A8 and A9 also saw, and passed alone with 6 tests. `typecheck` and `lint` passed.

Not tested for the review fixes: a real SQLite busy error during acknowledgement. The test throws from a fake host service.

## A11 Latest run read (2026-12-21)

Built: application 28.103 and the local/SSH route `GET /api/huddle/:profile/sessions/:sid/runs`, with reply `huddleRunsSchema` (`{latest: {session_id} | null}`) and feature constant `HUDDLE_RUNS_FEATURE` in `packages/shared/src/api/huddle/runs.ts`. `RuntimeStore.latestHuddleRun` is one query: the project's chats joined to `huddle_runtime_spawns` by chat and to the owner's `runtime_bindings` by key, kept when the owner's `launch_session_id` is the placement and its role is `huddle`, archived chats skipped, newest by the chat's `created_at` and then by insertion order. `HuddleExecutionService.latestRun` runs it inside the existing placement scope (authority, profile, project and huddle kind), checked again after the read. The route sits in `huddleExecutionRoutes`, whose `localHuddleAccess` refuses a remote lease. No migration, no runtime capability, no web change.

What the tests prove (`runs.test.ts`, a real database with real `RuntimeStore.prepare` owner bindings and spawn mappings as the host spawn store writes them, and a service whose owner controls, definitions and accounts throw on any use):

- 300 executions, one spawn each, across two owners of one placement (the first ended, as Pause leaves it), with chat creation times alternating between the owners. One GET returns the newest chat, on the second owner. A newer run of another huddle in the same project and a newer ordinary chat are ignored. Nothing touched the owner controls, and the service's home, where a retained read would copy a ledger, still does not exist.
- The one statement that joins the spawn mappings to their owners has this query plan: SEARCH the project's chats by `idx_sessions_project`, SEARCH the mapping by its unique `session_id`, SEARCH the owner by its primary key, then a temporary sort. No table is scanned in full.
- With no runs the reply is `latest: null`. Archiving the newest chat returns the previous run, which is on the other owner. With both owners ended and the huddle and its project archived, the read still returns 200 with that run. Archiving that run too returns null.
- Another profile is refused with 403 `profile_scope`, an ordinary chat with 400 `not_huddle`, an expired authority with 401 and a remote lease with 403 `profile_scope`.

`runs.test.ts` in shared covers the feature floor (28.103, not 28.102), a null and a session reply, and refuses a missing `latest`, a non-uuid id and extra keys.

Changed tests: `packages/shared/test/api.test.ts` names 28.103. `packages/shared/test/huddle/quiet-paging.test.ts` asserted the protocol was exactly 28.102 and now asserts 28.102 is supported, since a later minor keeps the capability. `runs.test.ts` joins the daemon Windows gate.

Failing first: with the tests present and no source change, the shared file failed all 3 tests (`huddleRunsSchema` undefined) and the daemon file failed all 3 tests on the 404 of the missing route.

Run on 2026-12-21:

- Windows: `runs.test.ts` with the gate files that import the changed store, service or route (`runtime-automated-launch`, `session-boundary`, `history-agent`, `huddle-migration`, `spawns/stop-completed`): 6 files, 31 passed, 2 skipped. `@puddle/shared`: 93 files, 787 passed, 17 skipped. `typecheck` and `lint` passed.
- Linux clone: `runs.test.ts`, `runtime-automated-launch` and every other `huddle/control` file that uses the execution route or service (`retained-history`, `execution`, `session-boundary`, `history-agent`, `retained-revision`, `cli-execution`, `execution-bindings`, `review`): 10 files, 37 passed. `@puddle/shared`: 91 files, 739 passed, 65 skipped. `typecheck` and `lint` passed.

Not tested for A11: no live daemon and no real huddle owner. The 300 executions are spawn mappings written as the host spawn store writes them, not runs of a live schedule. The read was not timed. No web caller exists until A15. No real Claude.

### A11 review fixes (2026-12-21)

An independent review of A11 reported one finding. It held and was fixed. No code change, no wire change and no protocol minor.

- SPEC and the roadmap promise that the read answers for a stopped or archived huddle, which A15 needs for paused schedules. It does, because `latestRun` uses the placement scope without admission, but no test showed it. A change that made the read admitting would have refused every paused or archived schedule and the suite would still pass. Now the second test of `runs.test.ts` ends both owners, archives the huddle placement and its project, and asserts 200 with the older run. Failing first: with the read made to refuse an archived placement (409 `huddle_archived`), the new assertion failed with 409 where 200 was expected. With the read made fully admitting, the test failed on its first read with `huddle_source_unavailable`. The service was then restored unchanged.

Run on 2026-12-21:

- Windows: `runs.test.ts`, 3 passed. `typecheck` and `lint` passed.
- Linux clone: `runs.test.ts`, 3 passed. `typecheck` and `lint` passed.

Not tested for the review fixes: an owner that a live Pause stopped. Both owners are ended through `RuntimeStore.finish`.

## Integration fix after A4 to A11 (2026-12-21)

The Linux check of the batch found `huddle/control/resources.test.ts` failing 6 of 6 runs on the new tip and passing 6 of 6 on the batch's start. Its "gates Start and Apply on owner spawn support" case was refused with "Select a runtime with huddle support and an available lifetime". The cause was the test, not the product. Its fixture models a release from before spawns by deleting `spawns` and `lifecycle` from the current capabilities. Since `spawnOptions` (A6 review fixes) and `completedCleanup` (A8) both require `spawns: 1`, that metadata was no longer valid, so the launcher's huddle check refused it. The A6 review fixes updated the other fixtures that model such a release but missed this one. It now drops `spawnOptions` and `completedCleanup` too. No product code changed.

Run on 2026-12-21:

- Windows: `pnpm typecheck` and `pnpm lint` passed. The file itself cannot pass on Windows, where the launcher refuses huddles.
- Linux clone: prep (typecheck, lint, build) passed. `resources.test.ts`, 3 passed. Every file under `daemon/test/huddle/control/` with the shared `test/huddle/` project files, 45 files and 175 tests passed.

## Not tested

Before A1 nothing had been tested. Since A1 the parser has unit tests only (above). Since A2 the navigator mode has unit tests and a browser check against the UI preview (above). Since A4 the row actions have unit tests and browser cases against the preview, with no host. No step of the manual script has run and no fact has been checked on a real Claude.

2026-12-20, after A17: A17 ran the existing huddle owner, lifecycle, recovery, operations and workers suites once on Windows, with reruns of the files that timed out. It built nothing, so it adds no coverage. Its results are in "Huddle owner discovery (A17, 2026-12-20)" in [windows-native.md](../host/windows-native.md). No live huddle owner connection, worker tree stop, reboot, sign-out or Fast Startup was exercised.
