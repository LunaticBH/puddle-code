# Memory and history: acceptance

Status: M1 built (2026-12-15). Nothing that imports, archives, indexes, searches or continues a chat is built yet. Design: [`docs/roadmap/memory-and-history.md`](../roadmap/memory-and-history.md). Branch: `integration`.

This document records what actually shipped and how it was verified. Each work package updates its row, the automated coverage and the "Not tested" list in the same commit as its behaviour.

The owner's Claude app export is not available yet. Asked on 2026-12-14, the owner answered "Later". Nothing below has run on a real export.

## Status

| Package | State | How it was verified | Where |
| --- | --- | --- | --- |
| M1 export shape script, early artifact facts and doc skeletons | done. The owner has not run the script on a real export (H1 to H3), and H4 and H8 have not run | unit and subprocess tests on synthetic ZIPs, on Windows and Linux, see Automated coverage | `packages/daemon/scripts/claude-export-shapes.mjs`, this document |
| M2 archive Markdown writer | not built | | |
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
| M15 continue builder | not built, waits for H4 | | |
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
| H4 | not run | the account that made the artifact | the owner | whether a file was saved, whether Claude asked before reading, where the file landed, its extension |
| H5 | not run | either | M15 | whether the Read tool returns a 60 KB, 1,500-line Markdown file whole |
| H6 | not run | either | M13, M14 | whether the skill is listed and used, which rules pre-approve it, which tool runs it on Windows |
| H7 | not run | either | M16 | whether a launch prompt runs after the trust dialog in a fresh chat folder |
| H8 | not run | the other account | the owner | what the Artifact tool does with the other account's private artifact |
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

## Not tested

- The script has never run on a real Claude app export. Its fixed lists (member names, fields, senders, block types, tool names, artifact commands, `<antArtifact` attributes and types, hosts and path words) are guesses from community parsers or plain guesses, as each list's comment says.
- Its conversation, message, block and artifact counts assume the shape of roadmap section 2.8. A real export of another shape gives zero counts there, and only its key paths show it.
- The read limit of 16 GiB, the 100,000-entry limit, the 4,000-path limit and the depth limit of 64 were not reached in a test. The read limit was checked with an injected limit of 1,000 bytes.
- A ZIP64 archive and an export of about 1 GB were not tested.
- The importer does not exist yet. Nothing reads an export into Puddle.
- H1 to H11 have not run.
