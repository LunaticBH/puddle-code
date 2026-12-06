# Chat mode: acceptance

Status: C1 built (2026-12-06). Nothing that reads transcripts in the daemon or shows a chat in the browser is built yet. Design: [`docs/roadmap/chat-mode.md`](../roadmap/chat-mode.md). Branch: `chat-mode`.

This document records what actually shipped and how it was verified. Each work package updates its row, the automated coverage and the "not tested" list in the same commit as its behaviour.

## Status

| Package | State | How it was verified | Where |
| --- | --- | --- | --- |
| C1 fact capture script and doc skeletons | done. The owner has not run the script on a real session yet (R1 to R7) | unit and subprocess tests in WSL (Linux) on synthetic transcripts, see Automated coverage | `packages/daemon/scripts/transcript-shapes.mjs`, this document |
| C2 bounded line reader and bounded JSON | not started | | |
| C3 Claude projection and shared entry schemas | not started | | |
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
| R1 | open | either | CLI record types, keys, `entrypoint`, whether `thinking` holds text. Run the script with `--from-start --once` on a finished CLI session |
| R2 | open | either | live append timing. Follow a live turn with the script and read `gap=` per line |
| R3 | open | either | `/clear` writes a new file. Follow the old file across `/clear`: nothing new should appear in it |
| R4 | open | either | manual `/compact`. Expect `system/compact_boundary trigger=manual` then a `user` line with `marks=[...compact-summary...]` in the same file |
| R5 | open | either | rewind and edit. Read `parent=` and `leaf=` on the lines after a rewind. `parent=unseen` means a record came before its parent in the file |
| R6 | open | either | subagent. The `result=[...]` keys of the `Agent` result show which key carries the agent id. Run the script on `<ref>/subagents/agent-<hex>.jsonl` too. The sibling `agent-<hex>.json` is not read by the script, see Not tested |
| R7 | open | either | permission prompt. Follow the file while a prompt waits and note the last lines and their `t=` against the time the status turns `waiting_input` |
| R8 to R30 | open | see roadmap | not covered by the script |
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

## Not tested

- The script has not been run on a real Claude Code session. R1 to R7 need the owner and one signed-in account.
- The script detects a replaced file only when the replacement is shorter or changes the 256 bytes before the read position. A replacement that keeps those bytes and the size is not noticed.
- The script never reads the sibling `agent-<hex>.json` metadata file that R6 asks about, because it reads only `.jsonl` transcripts. Its key names have to be recorded another way.
- The script was not run on Windows. It refuses `~/.claude` by real path, compared without case on win32, but that path was only tested on Linux. The live-follow and symbolic-link tests are skipped on win32, because Windows ends a child on SIGINT without running its handler and links need extra rights there. Windows has no `O_NOFOLLOW`, so there only the check on every tick stops a file swapped for a link, with a short window between that check and the read.
