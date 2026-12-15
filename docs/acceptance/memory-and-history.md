# Memory and history: acceptance

Status: M1 and M2 built (2026-12-15). The archive writer exists but nothing calls it yet, so nothing that imports, archives, indexes, searches or continues a chat is reachable. Design: [`docs/roadmap/memory-and-history.md`](../roadmap/memory-and-history.md). Branch: `integration`.

This document records what actually shipped and how it was verified. Each work package updates its row, the automated coverage and the "Not tested" list in the same commit as its behaviour.

The owner's Claude app export is not available yet. Asked on 2026-12-14, the owner answered "Later". Nothing below has run on a real export.

## Status

| Package | State | How it was verified | Where |
| --- | --- | --- | --- |
| M1 export shape script, early artifact facts and doc skeletons | done. The owner has not run the script on a real export (H1 to H3). H4 and H8 ran on a test page on 2026-12-15, see H4 and H8 results | unit and subprocess tests on synthetic ZIPs, on Windows and Linux, see Automated coverage | `packages/daemon/scripts/claude-export-shapes.mjs`, this document |
| M2 archive Markdown writer | done, not reachable yet (M4 calls it). Unverified against a real export until H1 and H2 run. The two H2 tests wait for the export | unit tests on synthetic conversations, on Windows and Linux, see Automated coverage | `packages/daemon/src/history/archive/`, `packages/daemon/test/helpers/claude-export.ts`, `packages/shared/src/api/artifacts.ts` |
| M3 history worker and streaming export reader | not built | | |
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

## Not tested

- The script has never run on a real Claude app export. Its fixed lists (member names, fields, senders, block types, tool names, artifact commands, `<antArtifact` attributes and types, hosts and path words) are guesses from community parsers or plain guesses, as each list's comment says.
- Its conversation, message, block and artifact counts assume the shape of roadmap section 2.8. A real export of another shape gives zero counts there, and only its key paths show it.
- The read limit of 16 GiB, the 100,000-entry limit, the 4,000-path limit and the depth limit of 64 were not reached in a test. The read limit was checked with an injected limit of 1,000 bytes.
- A ZIP64 archive and an export of about 1 GB were not tested.
- The importer does not exist yet. Nothing reads an export into Puddle.
- The archive writer has never run on a real export. The artifact tool form, the `<antArtifact>` form, a tool result's `name` and `is_error`, and where links and artifacts sit in a real chat are unconfirmed (H1, H2).
- Two M2 tests wait for H2 and are not written: a Claude Docs or Sheets link shape told apart from other links, and an artifact's type from the export's artifact list reaching the table. That later commit also bumps `puddle_archive`.
- The writer was only fed from memory and from the in-memory spool. M3's streamed reader and on-disk spool do not exist yet, so a conversation of hundreds of megabytes has not been written.
- The front matter was not parsed with a YAML parser, because none is a dependency. Each value was checked to be a one-line JSON string.
- No event-loop delay was measured. The writer runs in the history worker (D17), which M3 builds.
- H1 to H11 have not run.
