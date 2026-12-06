# Chat mode: acceptance

Status: C1, C2 and C3 built (2026-12-06). The daemon can read transcript lines safely and turn Claude records into typed entries, but nothing serves them and nothing shows a chat in the browser yet. Design: [`docs/roadmap/chat-mode.md`](../roadmap/chat-mode.md). Branch: `chat-mode`.

This document records what actually shipped and how it was verified. Each work package updates its row, the automated coverage and the "not tested" list in the same commit as its behaviour.

## Status

| Package | State | How it was verified | Where |
| --- | --- | --- | --- |
| C1 fact capture script and doc skeletons | done. The owner has not run the script on a real session yet (R1 to R7) | unit and subprocess tests in WSL (Linux) on synthetic transcripts, see Automated coverage | `packages/daemon/scripts/transcript-shapes.mjs`, this document |
| C2 bounded line reader and bounded JSON | done. Internal only, nothing calls it yet | unit tests in WSL (Linux) on synthetic files, see Automated coverage | `packages/daemon/src/sessions/transcript/lines.ts`, `bounded-json.ts` |
| C3 Claude projection and shared entry schemas | done. Internal only, nothing serves the entries yet. Built against the desktop-app survey, not a CLI session (R1, R6, R13, R14, R16, R20, R23 open) | unit tests in WSL (Linux) on synthetic records, see Automated coverage | `packages/daemon/src/agents/claude-code/transcript/`, `claude-code/sorted-key-sha256.ts`, `packages/shared/src/api/agents/transcript.ts`, `packages/daemon/test/helpers/claude-transcript.ts` |
| C4 pages, cursor, active chain and tail | not started | | |
| C5a transcript service with its guard | not started | | |
| C5b transcript route | not started | | |
| C6 view field and warm terminals | not started | | |
| C7 toggle, default setting and the pane shell | not started | | |
| C8 chat store, turns and fixtures | not started | | |
| C9 prose rendering (first milestone) | not started | | |
| C10 live follower | not started | | |
| C11 WS hints and live chat | not started | | |
| C12 continuity across switches | not started | | |
| C13 activity, thinking and markers | not started | | |
| C14 code blocks | not started | | |
| C15 bounded window, anchoring and restore | not started | | |
| C16a delivery readiness and the fail-closed TUI guard | not started | | |
| C16b composer and pending messages | not started | | |
| C17 working, waiting and limit states | not started | | |
| C18 subagent transcripts | not started | | |
| C19 HTML and SVG previews, artifact cards | not started | | |
| C20 phone layouts | not started | | |
| C21 prompt hook helper | not started | | |
| C22 owner prompt state | not started | | |
| C23 pending prompt on sessions | not started | | |
| C24 answer with a screen check | not started | | |
| C25 prompt card | not started | | |
| C26 attachments in the daemon | not started | | |
| C27 attachments in the composer | not started | | |
| C28 model and effort through launch | not started | | |
| C29 pickers and apply by restart | not started | | |
| C30 chat project creation | not started | | |
| C31 assistant output style seed | not started | | |
| C32 chat project UI | not started | | |
| C33 remote access review | not started, waits for open question 1 | | |
| C34 session-only /model and /effort | conditional on R26 | | |
| C35 question and plan answers | conditional on R11 | | |
| C36 screenshots, accessibility and acceptance | not started | | |

## Claude Code facts

The ids match section 12 of the roadmap. A fact moves to "confirmed" only with the `claude --version` it was checked on. Nothing below has been run on a real session from this branch.

| id | state | account | notes |
| --- | --- | --- | --- |
| R1 | open | either | CLI record types, keys, `entrypoint`, whether `thinking` holds text. Run the script with `--from-start --once` on a finished CLI session. Until it runs, `CLAUDE_TRANSCRIPT_CHECKED` stays null and every record version counts as unchecked |
| R2 | open | either | live append timing. Follow a live turn with the script and read `gap=` per line |
| R3 | open | either | `/clear` writes a new file. Follow the old file across `/clear`: nothing new should appear in it |
| R4 | open | either | manual `/compact`. Expect `system/compact_boundary trigger=manual` then a `user` line with `marks=[...compact-summary...]` in the same file |
| R5 | open | either | rewind and edit. Read `parent=` and `leaf=` on the lines after a rewind. `parent=unseen` means a record came before its parent in the file |
| R6 | open | either | subagent. The `result=[...]` keys of the `Agent` result show which key carries the agent id. Run the script on `<ref>/subagents/agent-<hex>.jsonl` too. The sibling `agent-<hex>.json` is not read by the script, see Not tested. C3 assumes `toolUseResult.agentId` (unconfirmed) |
| R7 | open | either | permission prompt. Follow the file while a prompt waits and note the last lines and their `t=` against the time the status turns `waiting_input` |
| R8 to R30 | open | see roadmap | not covered by the script. C3 built its projection against assumed shapes for R13 (interrupt note `[Request interrupted by user` and `toolUseResult.interrupted`), R14 (`quotaLimits.resetsAt` read as seconds below 1e11, else milliseconds), R16 (`queued_command` attachment `prompt`), R20 (image block `source.media_type` and `source.data`) and R23 (`frame-link` hidden). All unconfirmed |
| R31 | measured 2026-12-06 | none | counts only, over 26 existing top-level files (41,612 chain records), `docs/reports/2026-12-06-claude-transcript-format.md` section 9. No record precedes its parent. A parent is the previous chain record in 98.4 percent of cases, and every other case is a tool result whose parent is the assistant record that made the call. All 404 forks are parallel calls. No rewind was in the sample, so R5 still decides the branch display. Files were written by the desktop app at 2.1.284 to 2.1.330, not by the 2.1.303 CLI |

### Running the script

Run it from a plain terminal, never an agent shell, on a transcript in a Puddle test account folder. It refuses any file inside `~/.claude`. It prints structure only: time since start, gap since the previous line, byte length, record type and subtype, block types, version, entrypoint, key names, and where each record's parent sits among earlier records. It never prints message text, thinking, tool input or output, prompts, titles, paths, uuids or ids.

```sh
# Follow a live session from its current end (R2, R3, R5, R7). Ctrl+C prints a summary.
node packages/daemon/scripts/transcript-shapes.mjs "$PUDDLE_HOME/profiles/<profile>/sessions/claude-code/<key>/<ref>.jsonl"
# Read a finished session once, with a summary of types and keys (R1, R4, R6).
node packages/daemon/scripts/transcript-shapes.mjs <file.jsonl> --from-start --once
# One JSON object per line instead of text.
node packages/daemon/scripts/transcript-shapes.mjs <file.jsonl> --json
```

Record `claude --version` beside every result. Copy the script's output, not the transcript.

## Automated coverage

All runs in the WSL (Linux) clone of `chat-mode`.

- C1, `packages/daemon/test/scripts/transcript-shapes.test.ts` (14 tests). It writes a synthetic transcript with a distinct marker word in every place that holds content or a value the tool chose: user and assistant text, thinking and its signature, tool input values and keys, tool results, shell output, an MCP tool's own result keys, image data, cwd, git branch, slug, titles, last prompt, queued prompts, command arguments, task notifications, API error text, artifact URLs, account and session ids, uuids, request and message ids, and a subtype holding free text. It runs the script as a subprocess in text and JSON mode and checks that no marker reaches stdout or stderr. A deliberate mutation that printed an MCP tool's result keys made this test fail. It also checks the described structure (types, subtypes, block types, `thinking` text or empty, version, entrypoint, key names, tool names with MCP collapsed, parent positions including a parallel result, a compaction's logical parent and an unseen parent, `last-prompt` leaf, response block order, error, status and `resetsAt` unit, compaction trigger, command and notification marks), the summary, the text format, that an unfinished last line is not printed, that an unparsable line is reported by size only, live following from the end through an append, a split line, a replacement that shrinks the file, deletion and recreation, a stop with exit code 2 when the followed file comes back as a symbolic link into `~/.claude` (nothing from the target is printed), that a piped `--once` run over 20,000 lines prints every line and the summary (this failed with 16,740 lines before the script stopped calling `process.exit` straight after writing), the refusal of a file inside `~/.claude` (directly, through a symbolic link and in a child folder named `..cache`), of a non-`.jsonl` file, a missing file and a directory, the usage error, an oversized line reported by exact size without being held, and a multibyte character split over a chunk edge.

- C2, `packages/daemon/test/sessions/transcript/lines.test.ts` (16 tests) and `bounded-json.test.ts` (11 tests), on files the tests write. The line reader: offsets and parsing of complete lines, an unfinished last line not emitted with the cursor left at its start and read once finished, one `\r` stripped from `\r\n` (the byte count excludes it), blank lines skipped, a malformed line reported by offsets and size only with its content absent from the result, a 9 MiB line reported as `oversized` with its exact size through a mid-line continuation while no read is over 64 KiB, no line is held over 64 KiB and no request reads over 8 MiB plus one chunk, a 100 KiB line streamed through bounded JSON, a 2 MiB `api-request-blob` line skipped by type, the 8 MiB budget returning a continuation that loses and repeats nothing over 20 lines of 1 MiB, `maxLines` and an end offset, a 3-byte character split over a chunk edge in a small line and 4-byte characters split over chunk edges in a 200 KiB line, yielding to the event loop every 64 lines, and fixed-wording refusals for a start beyond the end, a negative start, a directory and a missing file (the message never holds the path). The backward scan: starts before an offset oldest first, the start of a 2 MiB line, a budget stop resumed with `scannedFrom`, and a resume exactly at a line boundary. Bounded JSON: an ordinary record kept whole when fed in 5-character pieces, a 3 MiB string cut to a 16 KiB head with its exact byte length and no split character, nesting cut at 64 levels, arrays cut at 256 items with a count, the retained size held under 256 KiB for a 3 MiB record, keys and long numbers bounded, the top-level `type` found late in a record and nested or non-string types ignored, malformed input never quoted, the type pass on a 2 MiB `api-request-blob` line returning after the first 64 KiB write with under 1 KiB retained, and a record whose type is not skipped still built. Two deliberate mutations (decoding each chunk on its own instead of with `StringDecoder`, and keeping the `\r` in the byte count) each made three tests fail. The neighbouring `test/scripts/transcript-shapes.test.ts` and `test/agents/claude-code/transcript-io.test.ts` still pass.

- C2 review fixes, now 21 tests in `lines.test.ts` and 12 in `bounded-json.test.ts`, each seen failing before its fix. Two keys over 256 bytes sharing their first 256 bytes are both left out with the record marked truncated. A file of 4,596 tiny lines (half malformed) stops at 4096 lines with `done: false`, with and without a larger `maxLines`, and a backward scan for 4,596 starts returns 4096. A 9 MiB line ending in `\r\n` resumed with `next` exactly at the `\n` reports its size without the `\r`. A symbolic link to a transcript is refused as `not_file` by both calls (skipped on win32). A wrong device or inode passed as `identity` is refused as `replaced` by both calls, and the right one reads normally. `test/scripts/transcript-shapes.test.ts` still passes.

- C3, `packages/daemon/test/agents/claude-code/transcript-projection.test.ts` (30 tests) on records from the new synthetic fixture helper `test/helpers/claude-transcript.ts`. Every projected entry is parsed with the shared schema, and every record carries marker words in `cwd`, `gitBranch`, `requestId`, thinking signatures, `accountUuid`, image and document data and `toolUseResult`, none of which may appear in any projection. Cases: a user string with every common field, a user text block, assistant text with message id, model, stop reason and thinking time, thinking with text and with only a signature (null text), an image as media type and decoded size without data, 80,000 bytes of two-byte characters cut to exactly 64 KiB on a character boundary, a record split into a message and a call in block order with distinct ids, three parallel calls sharing one message id with results in separate records (summaries from the command, path and pattern, digests equal to `sortedKeySha256` of each input, exact input sizes, previews that parse back, results parented on their calls), the digest independent of key order and null over 64 levels of nesting, a 200 KB tool input read through the real line reader on the bounded path giving a null digest and size and a preview within 2 KiB, list content with a `\r\n` text, an image, a `tool_reference`, a `document` and an invented item, a long error result with its 4 KiB head and 1 KiB tail, `Agent` and `Task` calls marked as subagent launches with the agent id read from the result and a malformed id refused, PowerShell and web tool summaries and no summary for an MCP tool, a rate-limit row with its reset time in seconds and in milliseconds, a system `api_error` with its retry, a compaction with its trigger and the summary that follows, an interrupt note and an interrupted tool result (result plus marker), a slash command plain and with `isMeta`, a `<command-message>`-only command, command output as a nameless command, a task notification, a queued command, every housekeeping type hidden by its type, meta records, reminders, caveats, other attachments and hook summaries hidden with their labels, a reminder block hidden inside a user record that keeps its other text, `frame-link` hidden under its own label, an invented record type, block type and system subtype as `unknown`, an oversized, a skipped and a malformed line, the reader's skip list, the chain fields of a call, a result, a compaction boundary, an attachment and a user record, and the version check with no pin. Two deliberate mutations (computing the digest on the bounded path, and checking `isMeta` before the command rule) each made one test fail.
- C3, `packages/shared/test/transcript.test.ts` (6 tests). One fixture of every entry kind parses unchanged, a field a newer daemon adds to a known kind is dropped, fifteen fields one character over their bound are refused, a malformed digest, agent id and cursor are refused, an unknown kind parses as `unknown` with the kind (cut to 64 characters) as its type, and an unknown kind with a broken cursor is still refused. It failed before the schemas were exported. The neighbouring daemon `test/agents/` (58 files), `test/sessions/transcript/`, `test/scripts/transcript-shapes.test.ts`, `test/sessions/terminal-agent-monitor.test.ts` and all of `packages/shared/test` pass.
- C3 review fixes, now 36 tests in `transcript-projection.test.ts`, 13 in `bounded-json.test.ts` and 21 in `lines.test.ts`, each new case seen failing before its fix. Read through the real line reader on the bounded path: a 300-item list result is marked `cut` with no tail, a result whose last text was dropped after twenty images spent the record budget is marked `cut` and its line `omitted`, a result where only image data was cut stays whole with its exact size, an assistant record past the budget marks its text cut and adds `record:cut`, and a 300-block user record adds `block:cut`. Bounded JSON reports `omitted` after the budget runs out and for a cut key, and not when every cut left a marker. An interrupted tool result followed by its note gives one `tool_result` with `interrupted: true` and one marker. A `queued_command` prompt given as a list keeps its text and labels its image, a long one is cut to 1 KiB, and a numeric one projects as `unknown`. Bash mode input projects as a command named `!`, and its stdout or stderr as nameless command output, as a string and as a text block. The neighbouring daemon `test/agents/` (57 files passed, 4 skipped), `test/sessions/transcript/`, `test/sessions/terminal-agent-monitor.test.ts`, `test/scripts/transcript-shapes.test.ts` and all of `packages/shared/test` (45 files) pass.

## Not tested

- The script has not been run on a real Claude Code session. R1 to R7 need the owner and one signed-in account.
- The script detects a replaced file only when the replacement is shorter or changes the 256 bytes before the read position. A replacement that keeps those bytes and the size is not noticed.
- The script never reads the sibling `agent-<hex>.json` metadata file that R6 asks about, because it reads only `.jsonl` transcripts. Its key names have to be recorded another way.
- The script was not run on Windows. It refuses `~/.claude` by real path, compared without case on win32, but that path was only tested on Linux. The live-follow and symbolic-link tests are skipped on win32, because Windows ends a child on SIGINT without running its handler and links need extra rights there. Windows has no `O_NOFOLLOW`, so there only the check on every tick stops a file swapped for a link, with a short window between that check and the read.
- C2 was not run on Windows. That a short-lived read handle lets Claude keep appending to, renaming and deleting the file there (section 7 of the roadmap) is inferred, not checked.
- C2 was not run on a real transcript. Whether `type` comes early in Claude's large lines, which decides how much the merged type pass builds before it skips, is not known (R1).
- C2 does not measure event-loop blocking directly. It yields every 64 lines or 1 MiB through an injected pause, and the test counts the pauses, not the time between them.
- The backward scan and the forward reader are separate calls, so a file replaced between them is only caught by the cursor check that C4 adds, or by `identity` once a caller passes it.
- The `lstat` check that stands in for `O_NOFOLLOW` on win32 and the FIFO case of `O_NONBLOCK` have no test.
- C3 was not run on a real transcript, from the CLI or the desktop app. Its fixtures follow the structure-only survey, so every shape below is assumed: CLI record types and keys and whether `thinking` holds text (R1), `toolUseResult.agentId` as the subagent id (R6), the interrupt note and `toolUseResult.interrupted` (R13), the `resetsAt` unit (R14), the `queued_command` attachment's `prompt` key (R16), image blocks (R20) and what `frame-link` marks (R23). The key naming a `tool_reference` item (`tool_name`, then `name`), the shape of a `document` item's media type (`source.media_type`), the nested error types of a system `api_error` and the tags of command output (`<local-command-stdout>`, `<local-command-stderr>`) and of bash mode (`<bash-input>`, `<bash-stdout>`, `<bash-stderr>`) are not in the survey at all and are guesses. Whether a `queued_command` prompt can be a list of blocks is not known either.
- C3 was not run on Windows. Backslash paths and PowerShell commands in tool inputs are covered by one summary case only.
- The digest a later prompt hook helper computes (C21) must use an exact copy of `sorted-key-sha256.ts`. Nothing checks that yet.
