# Claude Code JSONL transcript format: observed structure

Facts for the chat-mode design (`docs/roadmap/chat-mode.md`). Structure only. No message text, tool output, prompts or in-message paths were copied. Every number comes from two counts-only survey scripts run on 2026-12-06 against transcripts that already existed on the development machine. The scripts printed key names, value types, enumerated values of type-like fields and counts. They are not in the repository. Package C1 of the roadmap adds a script of the same kind for a live session.

## 0. What was sampled, and the biggest caveat

- 9,161 files exist under the owner's projects folder. 39 were sampled: 26 top-level `<project>/<session-id>.jsonl` files (most recent), 12 recent subagent files and the single largest file (about 387 MB). About 600 MB read, 103,644 lines, 0 parse failures, 0 lines over the 32 MB parse cap.
- Known: every sampled record that carries `entrypoint` says `claude-desktop`. Not one says a terminal or CLI entrypoint. `userType` is `external` throughout.
- Known: the versions seen run from 2.1.284 to 2.1.330. The installed binary is 2.1.303. No sampled record has version 2.1.303 exactly. The files were written by a newer bundled claude than the one Puddle will drive.
- Inferred: a session driven by Puddle through the installed 2.1.303 CLI may differ in optional keys and in which record types appear. The core shapes below were stable across all 11 versions seen. Anything else must be re-checked against a transcript Puddle itself produces. This was not checked here.
- Not checked: the sample is dominated by long agentic sessions with tools. Plain chat sessions are under-represented.

## 1. Record types

Counts are across the sample. "Chain" means the record has `uuid`/`parentUuid` and takes part in the conversation tree.

| type | count | chain | top-level keys (type) and notes |
|---|---:|---|---|
| assistant | 20,707 | yes | `message` object, `uuid`, `parentUuid`, `isSidechain`, `timestamp`, `sessionId`, `version`, `cwd`, `gitBranch`, `userType`, `entrypoint`. Often `requestId`, `slug`, `effort`, `apiBlockIndex`, `thinkingDurationMs`, `toolInputStreamMs`, `agentId` (sidechain only). Error rows add `isApiErrorMessage`, `error`, `apiError`, `apiErrorStatus`, `quotaLimits` |
| user | 12,826 | yes | `message` object, `promptId`, plus chain keys. Tool results add `sourceToolAssistantUUID` and `toolUseResult` (object, list or string). Optional `permissionDecision`, `origin`, `turnOrigin`, `turnPosition`, `isMeta`, `isCompactSummary`, `isVisibleInTranscriptOnly`, `imagePasteIds`, `agentId` |
| queue-operation | 10,217 | no | `operation` (enqueue 5,109, remove 3,135, dequeue 1,973), `timestamp`, `sessionId`, optional `content`, `reason`, `commandUuid`, `deliveryId` |
| api-request | 9,657 | no | request fingerprint: `params`, `shapeHash`, `requestDigest`, `tail`, `cacheControl`, `querySource`, `keep`, `base`. Internal bookkeeping |
| attachment | 7,075 | yes | `attachment` object with its own `type` (34 distinct values, see section 4). Optional `rendered`, `renderedRole` |
| api-request-blob | 6,257 | no | `hash`, `message` object (role user, assistant or system). Request bodies. Large |
| custom-title | 5,592 | no | `customTitle`, `sessionId` |
| last-prompt | 5,550 | no | `leafUuid`, `lastPrompt`, `sessionId` |
| atis-latch | 5,512 | no | `atis`, `sessionId`. Meaning not known |
| agent-name | 5,510 | no | `agentName`, `sessionId` |
| mode | 5,184 | no | `mode` (only `normal` seen), `sessionId` |
| relocated | 3,354 | no | `relocatedCwd`, `sessionId` |
| system | 2,271 | yes | `subtype`: stop_hook_summary 1,776, api_error 344, compact_boundary 80, informational 71. `level`: suggestion, error, info, notice |
| frame-link | 2,031 | no | `artifactCount`, `timestamp`, optional `frameUrl`, `title`, `path` |
| file-history-delta | 605 | no | `messageId`, `snapshotMessageId`, `trackingPath`, `backup`, `timestamp` |
| ai-title | 453 | no | `aiTitle`, `sessionId` |
| file-history-snapshot | 373 | no | `messageId`, `snapshot`, `isSnapshotUpdate` |
| api-request-shape | 134 | no | `shapeHash`, `shape` (`system`, `tools`). Very large |
| tools-used | 107 | no | `tools` list |
| artifact-autoreact-ledger | 64 | no | `v`, `accountUuid`, `artifacts` |
| cost-state | 52 | no | `totalCostUSD`, durations, line counts, `modelUsage`, `hasUnknownModelCost` |
| artifact-comment-monitor | 44 | no | `v`, `artifacts` |
| started / result / launched | 35 / 30 / 4 | no | workflow-run bookkeeping with `key`, `agentId`, `label`, `phase`, `result` |

Observations:

- At least 24 types appear in 39 files. The set is open. Treat any unlisted `type` as unknown.
- A `summary` record type was not seen. `last-prompt` carries a `leafUuid` and `ai-title`/`custom-title` carry titles.
- Only about 20% of lines are `user`/`assistant`. A chat projection reads a small slice of the file.
- `custom-title`, `last-prompt`, `mode`, `agent-name`, `atis-latch` and `cost-state` repeat many times per session (5,000 or more across 26 files). Latest wins is inferred, not verified.
- First record of a top-level file: `queue-operation` in 24 of 26, `custom-title` in 2. Last record: `cost-state` in 23, `artifact-comment-monitor` in 2, `system` in 1. A file does not start with a `user` record.

## 2. user and assistant records

`message` shape:

- assistant: `model` (str), `id` (str), `type` ("message"), `role` ("assistant"), `content` (always a list), `stop_reason`, `stop_sequence`, `stop_details` (null), `usage` (object), `container` (null), plus `diagnostics`, `context_management`, `input_transformations`. `stop_reason` values: `tool_use` 18,152, `end_turn` 2,407, `stop_sequence` 145 (the synthetic error rows), null 3.
- user: `role` ("user"), `content` is a string in 2,128 records and a list in 10,698.
- `usage` keys: `input_tokens`, `output_tokens`, `cache_creation_input_tokens`, `cache_read_input_tokens` (all int, always present), plus `cache_creation`, `server_tool_use`, `output_tokens_details`, `iterations`, `service_tier`, `inference_geo`, `speed`, `fallback_credit`.

Content block types seen in `user`/`assistant` records:

| block | where | count | keys (type) |
|---|---|---:|---|
| tool_use | assistant | 10,671 | `type`, `id` (str), `name` (str), `input` (object), `caller` (object) |
| thinking | assistant | 7,017 | `type`, `thinking` (str), `signature` (str) |
| text | assistant | 3,019 | `type`, `text` |
| tool_result | user | 10,669 | `type`, `tool_use_id`, `content` (str or list), optional `is_error` (bool) |
| text | user | 32 | `type`, `text` |
| image | user | 9 | `type`, `source` (`type` base64, `media_type` webp/jpeg/png, `data`) |
| (inside tool_result.content) | | | text 4,377, image 767, tool_reference 646, document 5 |

Tool use links:

- `tool_use.id` equals the later `tool_result.tool_use_id`. In the per-file check, all 14,055 results found their tool_use in the same file (0 orphans, counted across the `message` and `api-request-blob` blocks that carry them). Of 10,671 `tool_use` blocks, 2 had no result (interrupted or still open).
- The user record carrying a result also has `sourceToolAssistantUUID` (the assistant record's uuid, 10,669 records) and a record-level `toolUseResult` (10,244 records). `toolUseResult` is a richer, tool-specific structured copy. Seen key sets include `stdout`/`stderr`/`interrupted`/`isImage` for shell tools, `filePath`/`structuredPatch`/`oldString`/`newString` for edits, `file`/`type` for reads. Its shape is per tool and unbounded.
- One assistant record may hold several `tool_use` blocks (parallel calls). Each gets its own result block, usually in separate user records.
- Tool names (non-MCP) seen: Bash, Edit, Read, Write, PowerShell, Grep, Glob, Agent, Skill, WebFetch, WebSearch, ToolSearch, Monitor, Cron*, Workflow, TaskStop, SendMessage, SendUserFile, StructuredOutput, ScheduleWakeup and others. MCP tools (`mcp__*`) were 1,047 uses. `Agent` is the subagent launcher (31 uses). On Windows the shell tools are Bash 6,606 and PowerShell 370.
- Tool results can be large: user lines reach 1.48 MB at the largest and 577 KB at p99.

## 3. Chaining and identity

- Every conversation record has `uuid` (str) and `parentUuid` (str or null). 113 records have null parent: 11 user, 22 attachment, 80 system (the compact boundaries). Of 42,766 non-null parents, 100% resolved to a `uuid` in the same file.
- A compaction boundary has `parentUuid: null` and a separate `logicalParentUuid` (80 of 80) pointing at the record before the cut. A chain walker that follows only `parentUuid` stops at a compaction.
- Other identity keys on conversation records: `sessionId`, `version`, `cwd`, `gitBranch`, `timestamp` (ISO 8601 UTC string), `userType`, `entrypoint`, `slug`, `promptId` (user), `requestId` (assistant, groups blocks of one API response), `isSidechain`.
- `sessionId` equals the file stem for every record in the 26 top-level files (0 mismatches). The 1,858 mismatches in the whole sample are all in subagent files, so a subagent record carries the parent session's id, not its own file name. Inferred from the counts above, not read from a document.
- `cwd` is per record. 5 of 39 files contain more than one distinct `cwd`, and `relocated` records (3,354) carry `relocatedCwd`. The cwd of a session can change mid-file.
- File order and timestamp order disagree. 2,387 records have a timestamp earlier than a preceding record (assistant 2,246, attachment 1,986 in the top-level probe, user 439). The tree (`parentUuid`) is the order, not the file position or the clock.
- Subagent (sidechain) records: `isSidechain: true` (1,312 records, 0 inside top-level files), plus `agentId` (1,312, all of them) and `slug`. Some carry `sourceToolAssistantUUID`. They are stored in separate files:
  - `<project>/<session-id>/subagents/agent-<hex>.jsonl` (231 files in the whole folder), with a sibling `.json` (316 files, likely metadata, not opened).
  - `<project>/<session-id>/subagents/workflows/<run>/agent-<hex>.jsonl` (6,534 files) and other `.jsonl` there (773).
  - Beside them: `<session-id>/tool-results/*.txt|jpg|png|pdf` (large outputs moved out of the transcript, 1,468 files) and `<session-id>/workflows/*`.
- Windows note: the project folder name is the working directory with separators and the drive colon replaced by hyphens, so the mapping is lossy. `cwd` inside records is the reliable source. Not checked: junction or symlink behaviour.

## 4. Markers

| kind | what marks it | count in sample | notes |
|---|---|---:|---|
| compaction | `system` with `subtype: compact_boundary`, `level: info`, `compactMetadata` (`trigger` auto 77 or manual 3, `preTokens`, `postTokens`, `durationMs`, `preservedSegment`, ...), null `parentUuid` and `logicalParentUuid` | 80 | followed by a `user` record with `isCompactSummary: true` and `isVisibleInTranscriptOnly: true` (80 each). Its text starts "This session is being continued" in 11 user string records |
| /clear | no record seen | not seen | no `/clear` marker in the sample. Not proven absent. Whether a clear starts a new file was not checked |
| resume | no explicit record. `queue-operation` and `custom-title` repeats appear at file start | not seen as a distinct kind | a resumed session keeps its own file stem. Not distinguishable from a plain continuation in the sample |
| fork | `forkedFrom` key | not seen | key looked for on every record, never present |
| interrupted turn | `user` text block starting "[Request interrupted by user" (4). `toolUseResult.interrupted: true` on shell results. 2 `tool_use` without result | 4 prefix hits | the interrupt note is a user text block, not a record type |
| API error | `assistant` with `isApiErrorMessage: true` (143), `error` enum rate_limit 117, server_error 25, authentication_failed 1, `apiErrorStatus` 429 (117) or 403 (1) | 143 | `stop_reason: stop_sequence`, `stop_sequence: ""`, `usage` fields null. A separate `system` `api_error` (344) records retries with `retryAttempt`, `retryInMs`, `maxRetries`, nested `error` |
| usage limit | the rate_limit rows carry `quotaLimits` (`status: rejected`, `resetsAt` int, `rateLimitType`, `overageStatus`, `isUsingOverage`) | 117 | the reset time is machine-readable. This is what Phase 1 style limit detection could use. Rendering text was not copied |
| queued message | `queue-operation` (enqueue/dequeue/remove) and `attachment` `queued_command` (222, with `prompt`, `commandMode`, `origin`) | 10,217 and 222 | user text typed during a turn. `remove` has a `reason` |
| slash command | `user` string content starting `<command-name>` (8), `<command-message>` (5) | 8 | output arrives as `<local-command-stdout>` (8) with a `<local-command-caveat>` (8). These are plain strings inside `user` records, often with `isMeta` |
| hook | `system` `stop_hook_summary` (1,776: `hookCount`, `hookInfos`, `hookErrors`, `preventedContinuation`, `toolUseID`), `attachment` `hook_success` (142), `hook_additional_context` (54) | 1,972 | stop-hook summaries are the most common `system` record |
| summary record | `type: summary` | not seen | not present in this version range. Titles use `ai-title`, `custom-title` |
| meta/injected context | `user` with `isMeta: true` (477), content starting `<system-reminder>` (10 strings), `attachment` records | 7,075 attachments | attachment `type` values (34): total_tokens_reminder, deferred_tools_record, silent_turn_reminder, environment, deferred_tools_delta, queued_command, skill_listing, prompt_snapshot, file, edited_text_file, date, session_context, model, and others |
| task notification | `user` string starting `<task-notification>` | 1,201 | background task completions arrive as user text |
| origin of a user turn | `origin` object (`kind`, `producer`, `runId`) 1,564, `turnOrigin`, `promptSource` | | distinguishes typed input from scheduled or workflow input. Value sets were not fully enumerated |
| image paste | `imagePasteIds` list (7), user `image` blocks (9) | 9 | images are base64 inline, up to media types webp, jpeg, png |

## 5. Timing within a turn

Evidence, from timestamps only:

- Every assistant record holds exactly one content block in the multi-record case (`blocks_in_record=1` for all 17,323 records of multi-record responses). One API response (`message.id`, 10,352 of them) is written as several records: 3,384 responses have 1 record, 4,416 have 2, 1,973 have 3, 420 have 4, 103 have 5, 56 have 6 or more.
- Typical orders of block types within one response: thinking then tool_use (3,300), thinking then text then tool_use (685), thinking then tool_use then tool_use (683), thinking then text (626), thinking, thinking, tool_use (510).
- Records of one response carry different timestamps. Gap between consecutive records of the same response: median 1.70 s, p90 8.0 s, p99 71 s, max 180 s. First-to-last span: median 2.5 s, p90 13 s.
- 5,469 multi-record responses are consecutive in the file. 1,499 are interleaved with other records (for example a tool result or attachment written between two blocks of one response).
- Time from a tool_use record to its tool_result record: median 0.94 s, p90 6.1 s, p99 128 s, max 1,001 s.
- 20,704 of 20,707 assistant records already have a `stop_reason` set, even when more records of the same response follow. Only 3 are null.

What this supports: a record is written as each block completes, not once at the end of the turn. The multi-second gaps between blocks of one response fit that, because a single write at the end would give near-zero gaps. Records can also be interleaved with tool results while the response is still open.

What it cannot prove: live append timing. This is a finished file. Whether claude flushes a block the moment it completes, batches writes, or writes at the end of each API response is not provable from timestamps alone, because the timestamp could be taken when the block was generated and not when the line reached disk. The cleanest proof is to tail a live file during a real turn. That was not done. Reading `apiBlockIndex` (int on 20,562 assistant records) and `toolInputStreamMs` suggests block-level streaming bookkeeping, but this is inferred.

## 6. Line lengths (bytes)

| scope | n | median | p99 | max |
|---|---:|---:|---:|---:|
| all lines | 103,644 | 938 | 79,818 | 1,875,162 |
| assistant | 20,707 | 2,951 | 32,543 | 116,121 |
| user | 12,826 | 2,740 | 577,533 | 1,484,231 |
| attachment | 7,075 | 764 | 216,014 | 302,344 |
| api-request-blob | 6,257 | 1,838 | 166,513 | 1,875,162 |
| system | 2,271 | 816 | 3,082 | 3,742 |
| queue-operation | 10,217 | 611 | 10,497 | 23,253 |
| file-history-snapshot | 373 | 10,165 | 106,342 | 106,702 |
| api-request-shape | 134 | 215,032 | 249,151 | 249,151 |
| custom-title, last-prompt, mode, agent-name, atis-latch | | 83 to 215 | up to 365 | 365 |

- In this sample no line exceeded 1.9 MB. The sample had 0 lines over a 32 MB cap. Larger lines are plausible for image-heavy or huge tool output. Set the reader cap with room (for example 8 MB per line) and surface "line too large to show" rather than failing.
- The largest file was about 387 MB. A reader must stream from an offset, never load a file whole.
- The big lines are mostly `user` tool results and the internal `api-request*` records. A chat projection can skip `api-request*`, `file-history-*` and `atis-latch` without reading their bodies (it still has to scan the line).

## 7. Versions seen

| version | records |
|---|---:|
| 2.1.284 | 3,637 |
| 2.1.286 | 2,243 |
| 2.1.288 | 571 |
| 2.1.289 | 974 |
| 2.1.293 | 410 |
| 2.1.295 | 34 |
| 2.1.309 | 7,942 |
| 2.1.317 | 2,572 |
| 2.1.321 | 5,146 |
| 2.1.325 | 8,662 |
| 2.1.330 | 20,479 |

- 2.1.303 (the installed binary) was not seen. 2.1.296 to 2.1.308 are absent, and all later versions are newer than 2.1.303.
- `version` sits on conversation records and `api-request*` records, not on the housekeeping types. A single file can mix versions after a resume with an upgraded binary.
- Optional keys changed across these versions (for example `perTurnEffort`, `apiBlockIndex`, `requestRef` are on most but not all assistant records). The sample was not split by version, so which key arrived in which version was not checked.

## 8. What a chat projection can rely on, and what it must treat as unknown

Can rely on (stable across all 11 versions in the sample, 100% presence unless noted):

- One JSON object per line, UTF-8, no parse failures in 103,644 lines.
- Every record has a string `type`. Conversation records (`user`, `assistant`, `system`, `attachment`) have `uuid`, `parentUuid`, `timestamp`, `sessionId`, `cwd`, `version`, `isSidechain`.
- `message.role` and a `message.content` that is a string (user only) or a list of typed blocks.
- Block types `text`, `thinking`, `tool_use`, `tool_result` and `image`, with the key sets in section 2.
- `tool_use.id` to `tool_result.tool_use_id` linking, and `sourceToolAssistantUUID` as a second link.
- `parentUuid` resolving inside the file, except at a compaction, where `logicalParentUuid` bridges it.
- One API response may span several records with the same `message.id`, one block each.
- Top-level files are named by `sessionId`. Sidechain records live only in `subagents/` files and carry `agentId`.
- `quotaLimits.resetsAt` and `error: rate_limit` on error rows.

Must treat as unknown (show honestly, never drop silently):

- Any `type` or attachment `type` not in the tables above, and any new key on a known record. The set was 24 record types and 34 attachment types here.
- `toolUseResult` shape (per tool, unbounded) and `tool_result.content` as a list (text, image, tool_reference, document).
- Slash-command, caveat, reminder and task-notification text. They are in-band strings with tag prefixes, not fields.
- Whether a `/clear`, a resume or a fork leaves any marker. None was seen. A fork or resume must not be inferred from the transcript alone. Puddle's own placement and native-ref records are the source of truth for those.
- Order. File order, timestamp order and `parentUuid` order disagree in thousands of cases. Walk the tree and use the file only to find the latest leaf (`last-prompt.leafUuid` points at one).
- Whether the file is still being written. The last line may be a partial line during a live turn. A reader must ignore a trailing line without a newline.
- Live append timing (section 5). Do not design the live view on the claim that a block appears at once.
- Behaviour for `entrypoint` values other than `claude-desktop`, and for version 2.1.303. Pin the version the view was checked on, compare it with each record's `version`, and show a visible "unchecked version" notice when they differ.
- Windows specifics beyond the lossy folder name: path separators inside tool inputs, PowerShell tool results and junctions were not examined.

## 9. How records chain (roadmap fact R31)

Measured on 2026-12-06 with a third counts-only script over the 26 most recent top-level files (41,612 chain records). No login was needed and nothing was written.

- No record precedes its parent in the file.
- A record's parent is the previous chain record in 40,842 of 41,508 cases (98.4 percent).
- The other 666 are all tool results. Each one's parent is the assistant record that made the call, which is not the record just before it when several calls ran in parallel. All 10,244 tool results with `sourceToolAssistantUUID` have that record as their parent.
- 404 parents have two children, and none has more. Every one is an assistant `tool_use` record whose children are the next block of the same response and its own tool result. So a parallel call forks the tree, and results that nothing continues from stay as leaves. That is why 5 of 26 files have more than one leaf.
- No parent has two user text children. A rewind or an edited message was not in the sample, so its shape is still unknown (roadmap fact R5).
- Of 1,706 responses with two or more `tool_use` blocks, the next block's parent is the previous block 8,245 times, a tool result in between 1,771 times and something else 38 times.
- `last-prompt.leafUuid` resolved inside its file in all 5,561 records. The newest one names the last chain record in 25 of 26 files and its parent chain in the other.

Raw output:

```
totals
  chain records: 41612
  last-prompt records: 5561
  last-prompt leaf resolves in file: 5561
  null parent: 104
  files: 26
lines skipped over 32 MB: 0
where a record's parent sits
  parent is the previous chain record: 40842
  parent is an earlier, non-adjacent record: 666
non-adjacent parents, by child kind
  user:tool_result: 666
records that precede their parent in the file, by kind
children per parent
  1: 40700
  2: 404
forks with two or more user text children (the rewind shape): 0
fork shapes (parent kind -> child kinds), top 40
  assistant:tool_use -> assistant:tool_use, user:tool_result: 404
API responses with two or more tool_use blocks: 1706
how blocks of one response chain
  next block's parent is the previous block of the response: 8245
  next block's parent is a tool result in between: 1771
  next block's parent is something else: 38
parent of a tool result record
  parent is the assistant record that made the call: 10244
leaves per file (non-sidechain records without children)
  1: 21
  6-50: 3
  51+: 2
last-prompt.leafUuid
  newest leafUuid is the last chain record: 25
  newest leafUuid has no children: 25
  newest leafUuid is an ancestor of the last chain record: 1
  records after the newest leafUuid (sum): 1
```
