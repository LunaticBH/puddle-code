# Memory and history: acceptance

Status: M1, M2 and M3 built (2026-12-15). The archive writer, the history worker and the export reader exist but nothing calls them yet, so nothing that imports, archives, indexes, searches or continues a chat is reachable. Design: [`docs/roadmap/memory-and-history.md`](../roadmap/memory-and-history.md). Branch: `integration`.

This document records what actually shipped and how it was verified. Each work package updates its row, the automated coverage and the "Not tested" list in the same commit as its behaviour.

The owner's Claude app export is not available yet. Asked on 2026-12-14, the owner answered "Later". Nothing below has run on a real export.

## Status

| Package | State | How it was verified | Where |
| --- | --- | --- | --- |
| M1 export shape script, early artifact facts and doc skeletons | done. The owner has not run the script on a real export (H1 to H3). H4 and H8 ran on a test page on 2026-12-15, see H4 and H8 results | unit and subprocess tests on synthetic ZIPs, on Windows and Linux, see Automated coverage | `packages/daemon/scripts/claude-export-shapes.mjs`, this document |
| M2 archive Markdown writer | done, not reachable yet (M4 calls it). Unverified against a real export until H1 and H2 run. The two H2 tests wait for the export | unit tests on synthetic conversations, on Windows and Linux, see Automated coverage | `packages/daemon/src/history/archive/`, `packages/daemon/test/helpers/claude-export.ts`, `packages/shared/src/api/artifacts.ts` |
| M3 history worker and streaming export reader | done, not reachable yet (M4 and M5 call it). Unverified against a real export until H1 and H3 run | unit tests through a real worker thread on synthetic ZIPs, the dist entry and the host archive smoke test, on Windows and Linux, see Automated coverage | `packages/daemon/src/history/worker/`, `packages/daemon/src/history/import/`, `packages/daemon/src/history/errors.ts`, `packages/daemon/test/helpers/loop-delay.ts`, `scripts/lib/history-worker-smoke.mjs` |
| M4 archive store and import service | not built | | |
| M5 import routes, events and the profile deletion guard | not built | | |
| M6 archive list and reader routes | not built | | |
| M7 archive page, import dialog and read-only viewer | not built | | |
| M8a index file and catch-up | not built | | |
| M8b demand window and lifecycle | not built | | |
| M9 search route | not built | | |
| M10 opening a chat at a message | not built | | |
| M11 search in the UI | not built | | |
| M12 history grant, route file and agent routes | not built | | |
| M13 the puddle-history skill | not built | | |
| M14 installing the skill | not built | | |
| M15 continue builder | not built. H4 no longer blocks it: it ran on a test page on 2026-12-15, see H4 and H8 results | | |
| M16 continue route and session start | not built | | |
| M17 continue UI | not built | | |
| M18 memory view and imported memory | not built | | |
| M19 Claude app projects as chat projects (optional) | not built | | |
| M20 acceptance, screenshots and manual script | not built | | |

## Facts to confirm

The ids match section 12 of the roadmap. A fact moves to "confirmed" only with the `claude --version` it was checked on. Record structure only.

| id | status | account | waits for | what to record |
| --- | --- | --- | --- | --- |
| H1 | not run | none | the owner's export | the script's output: member names per ZIP, key paths of conversations, messages and blocks, empty names, missing uuids, sizes |
| H2 | not run | none | the owner's export | from the same output: `tool_use` names and the artifact tool's input keys and commands, `<antArtifact` counts, attributes and types, `claude.ai` URL shapes, and any member that lists artifacts |
| H3 | not run | none | the owner's export | from the same output: whether `memories.json` or another memory member exists, and its key paths |
| H4 | confirmed on a test page, Claude Code 2.1.303, auto mode (2026-12-15). Not run on an artifact made in a Claude app chat | the account that made the artifact | H2, for the address of a chat artifact | whether a file was saved, whether Claude asked before reading, where the file landed, its extension |
| H5 | not run | either | M15 | whether the Read tool returns a 60 KB, 1,500-line Markdown file whole |
| H6 | not run | either | M13, M14 | whether the skill is listed and used, which rules pre-approve it, which tool runs it on Windows |
| H7 | not run | either | M16 | whether a launch prompt runs after the trust dialog in a fresh chat folder |
| H8 | confirmed on a test page, Claude Code 2.1.303, auto mode (2026-12-15) | the other account | nothing | what the Artifact tool does with the other account's private artifact |
| H9 | not run | either | M17 (manual step 9) | whether a compacted continue resumes from `progress.md` without rereading parts |
| H10 | not run | both | M18 | where auto memory lands for a chat project with shared config off and on |
| H11 | not run | either | M16 (manual step 9) | whether the continue seed's rules stop the write questions and allow `Artifact` |

### Running the export script (H1 to H3)

Run it from the repository root in a plain PowerShell window, never an agent shell. Give every part of a split export at once, in any order. Nothing is extracted or written.

```powershell
# Text, one ZIP or several parts.
node packages/daemon/scripts/claude-export-shapes.mjs "<path to export part 1>.zip" "<path to export part 2>.zip"
# The same as one JSON document.
node packages/daemon/scripts/claude-export-shapes.mjs "<path to export>.zip" --json
# Only if keys or names print as <key> or <other>: also print names that are one short identifier.
node packages/daemon/scripts/claude-export-shapes.mjs "<path to export>.zip" --reveal-names
```

The owner reads the output before sharing it. By default it prints structure only: ZIPs by number, fixed member names and name patterns, key paths, counts, string lengths and link shapes, never a value, a path or a file name. With `--reveal-names` the output may hold names from the owner's own data (keys, tool names, file names), and it says so on its first and last lines. The owner decides what of it to share.

### H4 and H8 (no export needed)

Each runs in a plain terminal, in a Claude Code session the owner starts in a new empty folder. The artifact address is copied from the Claude app. The agent waits while the owner signs in.

H4. In a session signed in to the account that made the artifact, the owner sends:

> Save the full source of this artifact to a file in this folder and tell me the file name: `<artifact address copied from the Claude app>`

Record only: whether a file was saved (yes or no), whether Claude asked before reading (yes or no), whether the file landed in that folder or elsewhere, and the file's extension. Nothing else. Record `claude --version` beside it.

H8. The same message, in a session signed in to the other account. Record one of: read it anyway, asked for it to be shared, refused with an error. Record `claude --version` beside it.

### H4 and H8 results (2026-12-15)

The check did not run as the steps above say. The owner chose the test app over a plain terminal and had no artifact address to hand. So the agent published a private test page of 792 bytes through the Claude desktop app's artifact connector, and sent the H4 message itself in two Claude Code sessions started through Puddle, one on each of the owner's two accounts. Nothing the owner wrote was involved. Both sessions ran Claude Code 2.1.303 on Haiku 5.5 in auto mode, in a test repository folder both accounts already trusted. The address had the shape `https://claude.ai/artifact/<22 letters and digits>`.

| Fact | Account | Result |
| --- | --- | --- |
| H4 | the account that made the page | File saved: yes. Asked before reading: no. Landed in the session's folder. Extension `.html`. The tool line was `Artifact(read <address>)`, which received 792 bytes with 200 OK. `Write` then saved them under a name Claude chose, `artifact-<id>.html`. The saved file was byte for byte the published source |
| H8 | the other account | Refused with an error. `Artifact(read <address>)` received 0 bytes with 404 Not Found. No file was written, and nothing offered to share the page or to ask for access. Claude's reply said the artifact may be deleted or not shared with the signed-in account. The first attempt did not run at all (`auto mode's check had no usable answer`) and Claude tried once more by itself |

What these results do not cover:

- An artifact made inside a Claude app chat. The test page was published through the artifact connector. Whether a chat artifact has an address of the same shape, or any address, waits for H2.
- A session outside auto mode. In the default permission mode Claude Code may ask before `Artifact` or `Write`. H11 covers the rules that stop those questions.
- Claude Code newer than 2.1.303, the version the test app pins.
- A large artifact, an artifact of several files, and an artifact shared with the other account.

## Automated coverage

### M1 (2026-12-15)

`packages/daemon/test/scripts/claude-export-shapes.test.ts`, 13 tests, builds synthetic ZIPs with `yazl` in a temporary folder. Each marker is identifier-shaped and sits where the owner's own words, names or ids would: a conversation title, message prose in a content text block and in the flat `text` field, thinking, a tool input value and key, a tool result, an unlisted tool name, block type and sender, an artifact command, an attachment name and its `extracted_content`, a `files` name, an artifact id, a path word, a host and a query in links, an `<antArtifact` identifier, title and body, ZIP member file and folder names, a `project_memories` key and memory texts, a project's name, `prompt_template`, doc name and content, a name and email in `users.json`, the ZIP's own file and folder names, a 5 MiB string whose marker straddles a 64 KiB boundary, and invalid JSON with the marker where the parser fails. No marker, and not the temporary folder, reaches stdout or stderr, in text and JSON, from one ZIP and from a split export, with and without `--reveal-names`.

It also checks: `users.json` is listed by name and size and never opened (an injected entry opener records every member opened), members that are not JSON or have an unsafe name are never opened, exact counts for key paths and types, conversation totals, block types, tool names, artifact input keys and commands, `<antArtifact` tags (one straddling a 64 KiB boundary, and 300 links and tags shifted one character apart so some straddle every piece the parser hands the scanner), URL shapes (`<uuid>` against `<id>`) and the other-host count, a split export listed per ZIP with merged totals, at most 64 Ki characters held at once while a 5 MiB string is read (an injected counter), the read limit, entry names `../y`, `C:\y` and a 2,000-byte name counted and never printed, `--reveal-names` printing identifier-shaped names and hiding a key with a space, a key with a capital, an email, a uuid, a 41-character key, string values and hosts, the warning line first and last, byte-identical output across two runs, the command itself as a subprocess with `windowsHide: true`, no arguments, a missing file, a folder and a file that is not a ZIP, each with fixed text, its exit code and no path, and a URL and tag split at every position.

Three deliberate mutations each made tests fail: printing every key raw (5 failed), opening `users.json` (1 failed), and dropping the scanner's carry between pieces (2 failed, one of them the end-to-end count of 291 of 300 tags).

Runs on 2026-12-15 at the tip this package started from, `ba42fb0b`, with this package applied:

- Windows 11 x64: `pnpm typecheck` and `pnpm lint` pass (the daemon gate list now holds 467 files). `claude-export-shapes.test.ts` with `transcript-shapes.test.ts`: 2 files, 24 passed and 3 skipped (the precedent's POSIX-only cases), 5.0 s.
- Linux (WSL Ubuntu 24.04): typecheck and lint pass. The same two files: 27 passed, 1.9 s.

### M1 review fixes (2026-12-15)

One finding, accepted. The never-open rule for `users.json` compared the name exactly, while the JSON check lower-cased the extension. So `Users.json` or `users.JSON` in a re-zipped copy was inflated and walked, and listed as `<name>.json`. No value reached the output, but D16 says the file is never opened. The rule now compares the name in lower case. A root-level variant is listed as `users.json` with its sizes and never opened, and a nested one is listed by its pattern and never opened.

A new test puts `Users.json`, `users.JSON` and `projects/USERS.json` in one ZIP with an injected entry opener. Before the fix it recorded all three as opened. After it, only `conversations.json` is opened, both root variants are listed as `users.json` not opened, and the name and email markers appear in neither output.

- Windows 11 x64: `pnpm typecheck` and `pnpm lint` pass. `claude-export-shapes.test.ts` with `transcript-shapes.test.ts`: 2 files, 25 passed and 3 skipped (the precedent's POSIX-only cases).
- Linux (WSL Ubuntu 24.04): typecheck and lint pass. The same two files: 28 passed, 1.9 s.

### M2 (2026-12-15)

What was built. `packages/daemon/src/history/archive/` turns one conversation into the file of roadmap section 4.2. `model.ts` is the export's own JSON with large strings as spooled texts (UTF-8 length, longest backtick run, chunks) and messages as an async sequence. `format.ts` reads the messages twice, one at a time: the first pass hashes, counts, lists links and recovers artifacts, the second writes to an injected sink in pieces of about 64 KiB. It returns each message's byte offset and length, the links and the recovered artifacts with their row numbers, and chooses no file names. `message.ts` renders one message, `output.ts` encodes and batches, `json.ts` writes canonical and indented JSON piece by piece, `dates.ts` formats UTC dates with fixed month names, `fences.ts` holds markers, fences, info strings, the prose escape and `scanMarkers`, `artifacts.ts`, `tags.ts` and `replace.ts` find links and recover contents, and `digest.ts` is the source digest. The artifact link matcher moved unchanged from the web into `packages/shared/src/api/artifacts.ts`, and its test moved with every case kept. No wire shape, database or protocol changed. Nothing the owner can use changed, so SPEC and CHANGELOG are unchanged apart from the matcher's path in SPEC.

The prose escape. A prose line that starts with any number of backslashes followed by `<!-- puddle:` or by three or more backticks and a Puddle info kind gets one more backslash in front. Markdown shows it, `unescapeProse` removes exactly one, and nothing else in the owner's text changes. Lone surrogates in prose are written as U+FFFD, as any UTF-8 file would.

The digest's canonical form is pinned in `digest.ts` and in `digest.test.ts` with a known input, its exact canonical text and its hash `sha256:70ad85b7b8bf68f7947e95e658ddd3ead081e7c69889f2eedb25e13d6dfd34be`. A second, independent canonical writer in the test agrees.

Failing first. The five new test files were run with the new `src/history/` folder moved away: all five failed on the missing modules, then passed with it. Five deliberate mutations each made tests fail: no marker escape (4 failed), no opener escape (3), fences as long as the run instead of one longer (6), a scanner that ignores Puddle openers (5) and unsorted keys in the canonical JSON (4).

Tests, in `packages/daemon/test/history/archive/`:

- `format.test.ts`, 12 tests. Front matter is one `key: value` per line, each value an integer or a one-line JSON string with no raw control character, U+2028, U+2029 or BOM, for ten hostile titles (quotes, newlines, `---`, `#`, `key: value`, emoji, separators, a lone surrogate, a marker, YAML flow characters) and a hostile account label. No YAML parser is a dependency of the daemon or the workspace root, so none was used. An empty, blank or missing name becomes `Untitled chat, 4 March 2026` from a time with a zone. Prose comes from `content`, the flat `text` is used only without content, and the placeholder sentence never appears, also when split across spooled chunks. Seven backticks get an eight-backtick fence. Thinking, a tool call, a tool result named through its `tool_use_id`, an error result, an invented block, an attachment and a file each land in their form. A hostile tool name, a blank name, a block type with a backtick and newline and an attachment name of only a line break stay on one info line. Every message has one marker, and a missing uuid or time is left out. Offsets and lengths cover the messages exactly. A 5 MiB spooled string in prose, an attachment, thinking and a tool result is written in sink pieces of at most 256 KiB, each text read at most three times (digest, links, writing). One golden file, `__snapshots__/small-chat.md`.
- `forgery.test.ts`, 4 tests. Prose holding a marker, an already escaped marker, front matter fences, a Puddle opener, a seven-backtick run and an unclosed code fence, a tool result and an attachment holding a whole archive file, a thinking block holding closing fences of every length from 3 to 9 with markers between, and 60 generated hostile messages (CRLF, spooled chunks of 1 to 5 characters, hostile tool names and keys). In each, the markers `scanMarkers` finds in chunks of 1, 7, 64, 4,096 and 65,536 bytes and in one piece equal the writer's offsets and uuids, and their count equals the message count. Unescaping the first message's prose gives the owner's text back exactly.
- `fences.test.ts`, 13 tests: fence lengths, backtick and UTF-8 measures across every chunk size, info names (line breaks, CR, U+2028, U+2029, U+0085, NUL, backticks, tabs, a 120 code point cut that never splits an emoji, `unnamed`), every marker field combination and refusal of wrong shapes, the prose escape on 24 adversarial lines, its reversal, chunk independence for chunks of 1 to 40 characters, and the scanner across chunk sizes, with a 5,000-backtick fence and lines too long to be structure.
- `artifacts.test.ts`, 9 tests. Links are listed once in order of first mention with their message: both card shapes told apart, a chat link, a hypothetical Claude Docs link and project and share links classed other, http, other hosts, look-alike hosts and user-info links not listed, thinking not scanned. A link split at every position is found and one over 2,048 characters is dropped. An artifact created and updated twice recovers its final text. An update whose old text is missing, or found twice, keeps the last whole version and says so, a later update is skipped and counted, and a later whole version clears it. `<antArtifact>` tags are recovered from assistant text only, across 5-character chunks, the later tag of an identifier wins and an unclosed tag is not recovered. Every type is `unknown`, even where a tag names one. An artifact over 16 MiB keeps no content and its row has no local copy. A spooled artifact is updated through the spool.
- `digest.test.ts`, 7 tests: the pinned form and hash, equal digests for key order and whitespace, a different digest for one changed message, a spooled string hashed in chunks of 1, 2, 3, 5 and 65,536 characters (splitting a surrogate pair and ending on a lone surrogate) equal to the whole string, every prefix equal to a separate pass, and a prefix check that reads no further than its message.

`packages/daemon/test/helpers/claude-export.ts` builds conversations, messages, blocks, attachments, files, projects, memories, spooled texts, a collecting sink and a ZIP through `yazl`. Everything roadmap section 2.8 does not give is marked HYPOTHETICAL there: the artifact tool's name and input keys, the `<antArtifact>` tag, a tool result's `name` and `is_error`, the Claude Docs link shape and the keys inside a project's `docs`. M1's test keeps its own builder, which places privacy markers in ways the shared builder does not need.

Runs on 2026-12-15 at `060d8e88` with this package applied:

- Windows 11 x64: `pnpm typecheck` and `pnpm lint` pass (the daemon gate list now holds 472 files). The five new files with `claude-export-shapes.test.ts`: 6 files, 59 passed, 8.1 s. The whole `@puddle/shared` project, run once the matcher had moved (`a709b5ca`): 78 files passed and 1 skipped, 684 tests passed and 17 skipped.
- Linux (WSL Ubuntu 24.04): typecheck and lint pass. The same six files: 59 passed, 2.8 s. The whole `@puddle/shared` project: 76 files passed and 3 skipped, 636 tests passed and 65 skipped. No other test imports the matcher.

### M2 review fixes (2026-12-15)

Four findings, all accepted.

- An artifact update whose old text was over the spool threshold was read into one string, up to 16 MiB. Such an update now fails with the note "its old text is too large to match" and keeps the last whole version, and the old text is never read whole.
- An update with empty old text was noted as "found more than once". It now fails as naming no old or new text.
- A title holding U+FFFE or U+FFFF was written raw into the front matter, outside YAML 1.2's printable set. Both are now written as `\u` escapes.
- Both roadmaps still cited the removed web matcher file, and phase 4's A3 still planned to move it. They now cite `packages/shared/src/api/artifacts.ts` and say M2 made the move.

Failing first. A new `artifacts.test.ts` case updates an artifact with an empty old text: before the fix its note said "found more than once". Another updates a 3 MiB spooled artifact with a spooled old text one byte over 1 MiB, beside the same text in an update recovery ignores: before the fix the first was read four times against three for the ignored one (the writer's own streaming passes), and the note was "not found". `format.test.ts` gained a title holding both noncharacters, and its check refused the raw U+FFFE before the fix. All three pass after it.

- Windows 11 x64: `pnpm typecheck` and `pnpm lint` pass. The five archive files with `claude-export-shapes.test.ts`: 6 files, 61 passed, 8.2 s. The whole `@puddle/shared` project: 78 files passed and 1 skipped, 684 tests passed and 17 skipped.
- Linux (WSL Ubuntu 24.04): typecheck and lint pass. The same six files: 61 passed, 2.7 s. The whole `@puddle/shared` project: 76 files passed and 3 skipped, 636 tests passed and 65 skipped.

### M3 (2026-12-15)

What was built. `packages/daemon/src/history/worker/` is the history worker of D17. `HistoryWorkers` (`pool.ts`) keeps one `HistoryWorker` (`host.ts`) per profile. Nothing starts at daemon boot, and nothing in `daemon.ts` calls it yet. A thread starts on the first request, serves one request at a time from a queue of 8 (`history_busy` beyond it) and is asked to close after 15 s with no work. After its `exit` event no thread, port or timer is left. Messages (`protocol.ts`) carry a version, are checked with zod on both sides, and carry task data as a `v8.serialize` payload of at most 4 MiB (progress 4 KiB, at most one event each 250 ms). A larger reply fails with `history_worker_reply_too_large`, never cut. A thread that crashes, exits or runs out of memory rejects its requests with `history_worker_failed` and its reason, and a task that throws something other than a `HistoryError` fails with `history_worker_task_failed` and retires the thread. The next request starts a new one. Each thread has `resourceLimits` of 256 MiB old space, 32 MiB young space and 4 MiB stack (`thread.ts` says why). `drain()` refuses new work, cancels the running task, closes the thread, terminates it after 20 s if it ignores the close, and resolves after `exit`. `drainProfile()` does the same for one profile and refuses that profile until its thread has gone. An `AbortSignal` reaches a running task as a flag it polls at its boundaries. Tasks and their zod contracts register in `worker/tasks/`: a self-test that runs a `better-sqlite3` statement, creates an FTS5 table and opens a ZIP with `yauzl`, and the import read task. The entry (`entry.ts`) is found by `entry-path.ts`: `history-worker.mjs` beside the daemon bundle in a host archive, `entry.js` beside `entry-path.js` in `dist`, and under vitest the source, which tests bundle with esbuild as the huddle and update worker tests do. `scripts/build-tarball.mjs` bundles it as its own entry and runs `history-worker.mjs --self-test` with the staged Node (`scripts/lib/history-worker-smoke.mjs`, `windowsHide: true`, on every platform). `yauzl` moved from the daemon's dev dependencies to its dependencies, with `pnpm install --offline` (only that move changed in `pnpm-lock.yaml`).

`packages/daemon/src/history/import/` is the streaming export reader. `zip.ts` checks the parts (1 to 8, 2 GiB each, 8 GiB in all, regular files only), opens each with `yauzl` lazily, one entry stream at a time, refuses more than 100,000 entries, and refuses a part that is not a ZIP with `history_import_not_zip` and its part number. Entry names are compared as raw bytes and never used as paths. A name over 1,024 bytes is only counted. `users.json` in any letter case, in any folder and behind either slash is never opened. Inflated bytes are counted as they arrive and stop the read past 16 GiB with `history_import_too_large`, whatever the ZIP claims. A part is closed, its descriptor included, before the read returns. `reader.ts` feeds `stream-json`'s core parser 64 KiB at a time with streamed keys, strings and numbers, and waits for every pending spool write before it pulls more from the ZIP. `values.ts` builds one value with an 8 MiB held budget: a string past 1 MiB, or past what is left of the budget, goes to the spool in pieces with its UTF-8 length and longest backtick run measured as it is written. `conversations.ts` writes each conversation to its own spool file (`spool.ts`) as it is read, every message as one record and the other fields last, and skips a wrong-shaped conversation by index and uuid. `items.ts` reads `projects.json`, `projects/*.json` and `memories.json`. Spool files are named by a counter, created exclusively with mode 0600, and removed after the caller is done with them, and all that remain are removed when the read ends, fails or is cancelled. Copies of one uuid merge once every part has been read. The report (`report.ts`) holds counts, member kinds, indexes, uuid-shaped uuids and fixed reasons, every list bounded. `errors.ts` holds the typed codes, which cross the thread as a code with a part number, a limit name or a reason, never free text.

Kept, changed and new. An earlier engineer wrote most of this before a machine restart and nobody had run it. Read against the brief and run, these were kept as found: the worker's `contract.ts`, `entry.ts`, `entry-path.ts`, `host.ts`, `protocol.ts`, `runner.ts`, `thread.ts`, `tasks/`, the reader's `conversations.ts`, `items.ts`, `limits.ts`, `record.ts`, `report.ts`, `spool.ts`, `errors.ts`, the test helpers `history-worker.ts`, `history-worker-entry.ts` and `history-worker-tasks.ts`, `scripts/lib/history-worker-smoke.mjs`, the `build-tarball.mjs` and layout changes, the dependency move and the gate list lines. Changed: `pool.ts` (`drainProfile` deleted the worker before it had exited, so a request meanwhile started a second thread on the folder being removed), `zip.ts` and `reader.ts` (a part's descriptor was closed asynchronously after the read had returned), `values.ts` (the held text and the next chunk were joined into one string over 1 MiB before spooling), `loop-delay.ts` (see below) and both test files (the cases below marked new). New: `closeZip`, the `drainProfile` test, the part-closing test, the gate rule tests and the `USERS.JSON`, `Users.json` and `nested\users.json` cases.

The loop-delay gate. `packages/daemon/test/helpers/loop-delay.ts` measures the calling thread with `monitorEventLoopDelay` at a 5 ms resolution, as lateness past that resolution, around an idle baseline of 500 ms before and after the work. Windows wakes timers on its clock tick, so an idle Windows thread is 10 to 15 ms late on most samples. The first version of the helper compared raw numbers, and on Windows the idle baseline alone read p99 15.4 ms against the 16 ms gate. So the rule now takes off a timer floor, the lower of the two baselines' median lateness, before applying the gate. The work meets the gate: pass. It misses and both baselines meet it: fail. It misses and a baseline misses too: inconclusive, and the test is skipped with every number in the note. A stall shorter than one Windows tick cannot be seen on Windows, with or without the floor.

Failing first. The two new behaviours were tested before the fix: `drainProfile` let a request during the drain succeed on a new thread ("expected a rejection"), and the part-closing test saw one fs request still pending when the read returned ("expected 2 to be 1"). Both pass with the fix. The code that was found already written was checked by mutation instead, each restored afterwards, each making its test fail: `users.json` compared without lower case (the users test), the 1 MiB hold cap removed (the 5 MiB string test), the inflated-byte cap removed (the cap test), the merge order reversed (the merge test), the queue limit removed (the busy test), the idle close removed (the idle test), the final spool cleanup removed (the spool test), `closeZip` replaced by `zip.close()` in the read (the part-closing test) and the timer floor set to zero (the gate rule test).

Tests:

- `packages/daemon/test/history/worker/worker.test.ts`, 22 tests. `better-sqlite3` runs a statement and creates an FTS5 table inside the worker, on another thread id. The bundled entry passes the archive smoke check and its process exits by itself. Nothing exists before the first request, and after the idle period (an injected clock) the thread's `exit` event arrives, no timer is pending and the process's active resources equal those before. A burst reuses one thread and a later request gets a new one. Two profiles get two threads. A 100 ms synchronous loop on the calling thread fails the gate, and the same loop inside the worker passes it. A task that throws is `history_worker_task_failed` without its text, a thread that calls `process.exit` and a thread that runs out of memory (24 MiB old space) are `history_worker_failed` with `exited` and `out_of_memory`, each with the queued request rejected, and the next request gets a new thread. A third queued request over a limit of 2 is `history_busy`. A reply of 4 MiB and one byte is `history_worker_reply_too_large`, an input as large is `history_worker_input_too_large`. `drain()` resolves only after `exit`, cancels the running task, refuses the queued one and later ones. `drainProfile` refuses its profile until its thread has gone, leaves the other profile's thread, and then starts afresh. A running task stops at its next boundary, a queued or already aborted request is refused at once, and the worker is usable after. The TypeScript entry is refused with `history_worker_unavailable`. The gate rule passes, fails and is inconclusive on the right numbers, and a Windows tick floor passes while a 100 ms stall still fails. The entry resolution returns the bundle, the `dist` file, the source and nothing, for each layout.
- `packages/daemon/test/history/import/reader.test.ts`, 16 tests, run through the worker (one in this thread). A 200 MiB conversation of one hundred 2 MiB thinking strings, generated as a stream, reads with no spool file left and the gate met (numbers below). Two parts holding three conversations merge by uuid: the later `updated_at`, then more messages, then the first copy read. A 5 MiB string in a header field, a thinking block, a text block ending on a lone surrogate and a project doc is never held over 1 MiB (an injected observer) and reads back with the same source digest. A conversation whose `chat_messages` is a string or a number, one holding a message that is a string, a conversation that is a string or an array, one with no uuid and one whose uuid is not a uuid are each skipped by index and uuid while three conversations import. A member cut off part-way, and one turning invalid part-way, keep the two conversations before the fault, also when the fault lies past the first 64 KiB piece, and report `endedEarly` with 2 items. A `conversations.json` that is not an array is reported and the other members are read. Conversations and messages with only a uuid, or nothing, parse. Entries named `../x`, `C:\x`, `projects\a.json`, `projects/../conversations.json` and a 2,000-byte name are never opened, nothing appears outside the spool, and the long name is counted. A cap of 1,000 inflated bytes stops an honest ZIP and one whose headers claim 10 bytes with `history_import_too_large`, and with the default cap the lying ZIP reads whole. A part that is not a ZIP is refused with part 2, and nine parts are refused. A ZIP64 file (its end record checked) reads. `users.json`, `USERS.JSON`, `Users.json`, `Users.JSON`, `nested/USERS.json` and `nested\users.json` are listed and never opened (an injected entry opener records every opened name), and no name or email marker reaches the result. `projects.json` with two projects and a `projects/` folder with one project and an array of one project and one string are read, `memories.json` once and not when absent. No spool file is left after success, a visitor that throws and a cancel at a conversation boundary, and every spool file is mode 0600 on POSIX. After success, an entry-count refusal, a cancel at the first member and a throwing visitor, no part close is still pending. The report of an export with markers in titles, prose, thinking, a project and memories, a skipped message and a member name holds no marker.

Runs on 2026-12-15 at `62fd1f29` with this package applied:

- Windows 11 x64: `pnpm install --offline` reported "Already up to date". `pnpm typecheck`, `pnpm lint` (daemon gate list 474 files) and `pnpm build` pass. The two new files with M1's `claude-export-shapes.test.ts` and M2's five archive files: 8 files, 99 passed, 30.8 s. `node --test scripts/lib/host-archive/layout.test.mjs`: 13 passed. The `dist` layout, started by its default entry resolution from a script importing `dist/history/worker/pool.js`, ran the self-test (SQLite 3.53.2, FTS5, `yauzl`) and drained, and `node dist/history/worker/entry.js --self-test` printed its line and exited 0. One host archive build into a separate folder, 22 s: `history-worker` bundled (0.8 MB), "history worker smoke test passed: puddle history worker ok sqlite 3.53.2", and the ZIP holds `daemon/history-worker.mjs`.
- Linux (WSL Ubuntu 24.04): typecheck, lint and build pass. The same 8 files: 99 passed, 14.9 s. One host archive build: the same smoke line, and the tarball holds `daemon/history-worker.mjs`.

Loop-delay numbers (lateness past the 5 ms resolution, raw, then the floor taken off for the gate):

| Run | OS | Floor | Idle before p99 | During p99 | During max | Idle after p99 | Verdict |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 100 ms loop on the calling thread | Windows | 10.5 ms | 14.3 ms | 95.4 ms | 95.4 ms | 12.2 ms | fail, as it must |
| 100 ms loop in the worker | Windows | 10.6 ms | 13.7 ms | 12.1 ms | 12.1 ms | 11.4 ms | pass |
| 200 MiB conversation read, 20.8 s | Windows | 10.5 ms | 14.3 ms | 12.2 ms | 14.7 ms | 12.9 ms | pass |
| 100 ms loop on the calling thread | Linux | 0.1 ms | 0.3 ms | 96.4 ms | 96.4 ms | 0.3 ms | fail, as it must |
| 100 ms loop in the worker | Linux | 0.1 ms | 0.3 ms | 0.8 ms | 0.8 ms | 0.2 ms | pass |
| 200 MiB conversation read, 10.2 s | Linux | 0.1 ms | 0.2 ms | 0.3 ms | 1.8 ms | 0.4 ms | pass |

The Windows 200 MiB read took 9.5 s when its file ran alone and 20.8 s beside the other files. Both finish in well under a minute on both OSes, so the test uses the roadmap's full 200 MiB.

### M3 review fixes (2026-12-15)

Five findings, all accepted. Four were real defects and one asked for missing tests.

- Spool files were named `s1.spool`, `s2.spool` and so on, created exclusively. A worker terminated mid-read runs no cleanup, so its files stayed, and the next read of the same spool folder failed on the first name with an untyped `EEXIST` that retired the worker. Each read now starts its names with a fresh random token, and leaves files it did not make alone. A spool file that cannot be created is `history_import_unreadable` with reason `spool`, never an untyped failure. Removing what a terminated worker left is the spool folder owner's job (Deviations).
- Cancellation was polled only before a member and between conversations, so a drain during one large conversation waited for its end, and the 20 s terminate could cut the read and skip its cleanup. It is now also polled before each 64 KiB parsing piece.
- A thread that retired after an unexpected task failure had no terminate deadline. If the failed task left something that kept it alive, every later request for that profile waited behind it. A retiring reply now arms the drain deadline.
- One spool file whose removal failed stopped the cleanup of the others and replaced the read's result or its typed error with an untyped one. Removal now never throws, retries a Windows `EBUSY` or `EPERM` through `rm`'s own retries, stays pending after a failure so a later call tries again, and the read reports how many of its files it could not remove (`spoolNotRemoved`).
- Cancellation at a conversation boundary inside a parse had no test. One now cancels after two kept conversations, in the second part's member.

Failing first. The new worker test saw no deadline armed after a retiring failure ("expected +0 to be 1"). The new spool tests failed with the untyped `EEXIST` and with `rm`'s "Path is a directory" thrown out of the removal and out of the read. The mid-conversation test saw 6,390 string holds after the cancel flag was set, of 6,391 in the whole read, against a bound of a quarter. All pass with the fixes. The boundary cancellation test passed before the fixes as well, as expected: that finding asked for coverage, not a change.

New tests: `worker.test.ts` gains a task that throws while a ref'd timer keeps its thread alive (an injected clock fires the deadline, the queued request runs on a new thread). `reader.test.ts` gains four: stale files of both name forms are left alone and the read succeeds, a spool file replaced by a directory leaves the result intact with `spoolNotRemoved` 1 and the other files removed, a cancel at the boundary after two kept conversations in a second part leaves no spool file and no pending part close, and a cancel inside one 400-message conversation stops within one piece and leaves no spool file. `spool.test.ts` is new: a name that exists is refused with the typed error, and a removal that fails resolves false and succeeds on a later call. It joins the daemon gate list.

Runs on 2026-12-15 at `4e5c888a` with the reader fixes applied:

- Windows 11 x64: `pnpm typecheck`, `pnpm lint` (daemon gate list 475 files) and `pnpm build` pass. `packages/daemon/test/history` (8 files): 92 passed, 15.9 s. Reader, worker and `claude-export-shapes.test.ts`: 57 passed. The 200 MiB read alone took 10.1 s, floor 10.3 ms, during p99 15.3 ms and max 16.6 ms raw, idle before p99 15.0 ms, after 13.5 ms: pass. One host archive build into a separate folder, 12 s: "history worker smoke test passed: puddle history worker ok sqlite 3.53.2".
- Linux (WSL Ubuntu 24.04): typecheck, lint and build pass. `packages/daemon/test/history` with `claude-export-shapes.test.ts`: 9 files, 106 passed, 16.8 s. The 200 MiB read took 11.4 s, floor 0.1 ms, during p99 0.3 ms and max 22.6 ms, idle before p99 4.5 ms: pass. A 100 ms loop on the calling thread read p99 98.4 ms (fail, as it must), the same loop in the worker 0.8 ms. One host archive build from the cached pinned Node: the same smoke line, and the tarball holds `daemon/history-worker.mjs`.

## Not tested

- The script has never run on a real Claude app export. Its fixed lists (member names, fields, senders, block types, tool names, artifact commands, `<antArtifact` attributes and types, hosts and path words) are guesses from community parsers or plain guesses, as each list's comment says.
- Its conversation, message, block and artifact counts assume the shape of roadmap section 2.8. A real export of another shape gives zero counts there, and only its key paths show it.
- The read limit of 16 GiB, the 100,000-entry limit, the 4,000-path limit and the depth limit of 64 were not reached in a test. The read limit was checked with an injected limit of 1,000 bytes.
- M1's script was not run on a ZIP64 archive. An export of about 1 GB was not read by the script or the reader. The reader's largest input was a 200 MiB conversation.
- Nothing calls the reader or the worker yet (M4 and M5), so nothing reads an export into Puddle. The reader has never run on a real export (H1, H3): its member names, the merge fields `uuid`, `updated_at` and `chat_messages`, and the shapes of `projects.json`, `projects/*.json` and `memories.json` come from roadmap section 2.8.
- The reader's caps of 8 parts, 2 GiB a part, 8 GiB in all, 100,000 entries, 16 GiB inflated and 250,000 conversations were not reached at full size. Parts and the inflated cap were checked with nine parts and an injected 1,000-byte cap, and the entry cap with an injected cap of 0.
- A ZIP64 file was read only in the form `yazl` writes (forced ZIP64 records on a small file), not a file over 4 GiB.
- An encrypted entry or one with a compression method other than stored or deflate is counted as unreadable and was not tested.
- The worker's 20 s terminate deadline and the 250 ms progress coalescing were not tested with a real wait. The deadline was tested with an injected clock, for a retiring thread kept alive by a timer. Progress was seen only as the first event of a task.
- Cancellation inside a conversation was tested in the daemon's thread, not by an `AbortSignal` or a drain reaching the worker during a large read.
- A Windows removal refused by `EBUSY` or `EPERM` was not reproduced. A removal failure was tested with a directory in the file's place.
- Memory use was bounded by design and by the hold observer, not measured as the worker's heap. The 256 MiB worker heap limit was not reached by the reader. The out-of-memory path was tested with a 24 MiB limit.
- The spool holds a copy of every kept conversation until the last part has been read, with spooled strings as UTF-16. Its disk use against storage admission belongs to M4 and M5 and was not measured.
- The worker was never started by the daemon itself, through `daemon.ts`, maintenance or shutdown. `drain()` and `drainProfile()` were tested only on their own.
- The archive writer has never run on a real export. The artifact tool form, the `<antArtifact>` form, a tool result's `name` and `is_error`, and where links and artifacts sit in a real chat are unconfirmed (H1, H2).
- Two M2 tests wait for H2 and are not written: a Claude Docs or Sheets link shape told apart from other links, and an artifact's type from the export's artifact list reaching the table. That later commit also bumps `puddle_archive`.
- The writer was only fed from memory and from the in-memory spool. M3's reader offers conversations through the on-disk spool, but the writer was not run on them (M4 does that), so a conversation of hundreds of megabytes has not been written.
- The front matter was not parsed with a YAML parser, because none is a dependency. Each value was checked to be a one-line JSON string.
- No event-loop delay was measured while the writer runs. The reader's was measured (M3), with the stalls shorter than one timer tick invisible on Windows.
- H1 to H11 have not run.
