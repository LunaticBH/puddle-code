# Plan: joining the official repository into integration

Written 2026-12-30. Nothing in this plan is built yet.

Read again from 2027-01-02: since the fork protocol counter (`docs/roadmap/fork-protocol-counter.md`),
application 28.n for n from 47 to 120 reads as fork n. The text below keeps its numbers.

The fork carries a native Windows port, chat mode, account switching, Shut down, memory and history,
artifacts and peer agents on top of the official repository as it stood on 2026-12-06. This batch
joins the two in four merges. The owner's first rule: continuing his chats exactly where they left
off matters more than anything else. Nothing here may lose a chat, a session, an account or a row of
his database.

## 0. Facts checked for this plan

- The official repository is the remote `origin`. Its main is a2413fbd. The shared base with
  integration is 0a8fd1f0. integration was at ff0b330d when this plan was written.
- `git merge-tree --write-tree --name-only` of each release point into ff0b330d reports 15 files in
  conflict at v0.5.13 (229c2813), 38 at v0.6.2 (9f9d74e7), 65 at v0.6.4 (b3db9b4a) and 100 at the head
  (a2413fbd). Each list is counted against ff0b330d. It shifts once the earlier step lands.
- Commits and files per step: 3 commits and 53 files to v0.5.13, 29 and 203 to v0.6.2, 27 and 182 to
  v0.6.4, 23 and 482 to the head.
- Correction to the brief: the base protocol was 28.36, not 28.35. Base 28.36 is "optional desktop
  profile registration and profile-scoped notification claims" on both sides. Upstream's own minors
  are 37 to 46. Ours are 37 to 109.
- Correction to the brief: both sides moved the runtime protocol from 1.2 to 1.3 with different
  meanings. Upstream 1.3 is the optional `command_args` on a provider launch. Ours is the Windows
  `challenge`, `proven` and `shutdown` messages, Windows host paths and the `windows` supervision
  kind. Because both sides changed the same line to the same text, Git reports no conflict there.
- Remote protocol is 5 on both sides.
- Upstream's database migrations in the range: 053 `agent-command-flags` (in v0.5.13), 054
  `session-last-prompt` (in v0.6.3), 055 `native-prompt-time` and 056 `runtime-reboot-resume` (both
  in v0.6.4). An official database is therefore at 52 (v0.5.12 and older), 53 (v0.5.13 to v0.6.2), 54
  (v0.6.3) or 56 (v0.6.4 and later). No official release left a database at 55.
- Upstream did not change `pnpm-lock.yaml`. Package versions move from 0.5.11 to 0.6.4 on upstream's
  side only, so the merge takes 0.6.4 without a conflict.
- At the head, upstream split SPEC.md into a 78 line index over `docs/spec/`, shrank CLAUDE.md to 58
  lines over `docs/engineering/`, split PROTOCOL.md into an 82 line rule file plus
  `packages/shared/protocol/*.md` and a separate `packages/shared/RUNTIME_PROTOCOL.md`, and moved
  documents into topic folders. Ours are 6,397, 1,416 and 3,576 lines.

## 1. Database migrations

### 1.1 Design: two counters, one database

The lead's starting position holds, with one change: the fork counter lives in SQLite's
`application_id` header word, not in a table.

- `user_version` keeps upstream's meaning exactly. It counts upstream's numbered migrations, and
  `packages/daemon/src/db/migrations/` stays byte-identical to upstream's, index included.
- The fork track is a second ordered list in `packages/daemon/src/db/fork/migrations/`, entries
  `001-runtime-limits.ts` to `015-peer-moves.ts`. Entry n is our old migration 52 + n. Its `name`
  and `sql` are byte-identical to the old file. Only `version` changes, from 53..67 to 1..15. Comments that cite
  old numbers are restated as "fork migration F01 (was 053)".
- The fork counter is `application_id = 0x50460000 + n` (the high half reads "PF"). Zero means fork
  track 0. Any other value is refused before any write, because something else owns the word.
- `FORK_SCHEMA_VERSION` (15 after this batch) sits beside upstream's untouched
  `DATABASE_SCHEMA_VERSION` in `db/fork/migrations/index.ts`.

Why the header word and not a table:

- The Windows CLI reads the schema from the file header without SQLite
  (`cli/src/lib/installation/windows/sqlite-schema.ts`), so that it never creates sidecar files. The
  fork counter sits at offset 68 of the same page 1, so the same bounded reader and its WAL frame scan
  read both counters. A table needs SQLite.
- It is written inside the migration's own transaction. A scratch run with the repository's
  better-sqlite3 showed it rolled back with a failed transaction, kept after commit and kept after
  VACUUM, in WAL mode.
- An official build sees no extra schema object.

### 1.2 Opening order

`openDatabase` in `db/db.ts` gains three seam lines that call fork-owned code in `db/fork/`:

1. Read both counters and classify the file (`db/fork/tracks.ts`, pure and read-only). Refuse before
   changing the journal mode or writing anything when the file is newer than this build on either
   counter, when `application_id` is foreign, or when the shape does not match its counters. The
   classification uses its own read-only connection (`readonly: true, fileMustExist: true`), closed
   before the read-write one opens. A missing or empty file skips it. Reason (checked 2026-12-30): a
   read-write connection that closes after a refusal checkpoints any committed WAL frames into the
   main file, so a refused file would change. A read-only connection leaves both files as they were.
   Today's `db.ts` has the same gap. Corrected on 2027-01-01 (review finding F3): a read-only
   connection may create `-shm`, and `-wal` when none exists, and refusals raised after the
   read-write open (the counter recheck, host maintenance on another upstream counter) may still
   checkpoint committed frames into the main file. The content and both header words stay unchanged.
2. Journal mode, foreign keys and busy timeout, as upstream has them.
3. If the file is a legacy fork database, the bridge (`db/fork/bridge.ts`) runs in one transaction:
   it sets `user_version = 52` and `application_id = 0x50460000 + (old − 52)`. It writes nothing else.
   One copy of the file is kept first (1.2a).
4. Upstream's `migrate()` runs unchanged on `user_version`.
5. The fork track runs after it, each entry in its own transaction with the same foreign key
   handling, setting `application_id` instead of `user_version`.

Upstream's track always runs before the fork track. A fork migration may therefore rely on every
upstream migration of the same build. An upstream migration never relies on ours.

`migrate: false` (host maintenance) requires both counters to equal this build's and the file not to
be legacy. A legacy file is "not the current schema" and is refused there, as today.

### 1.2a The kept copy before the bridge

Added by the lead on 2026-12-30. A pre-merge build cannot undo the bridge. After it, upstream's 053 to
056 run, and a pre-merge build then fails on its first migration (1.7). So a legacy fork database is
copied once before the bridge runs.

- The copy sits beside the database as `<database file name>.before-fork-track-<old user_version>`,
  with the database's own private permissions.
- SQLite itself makes it, from the read-only connection of step 1 (`VACUUM INTO`, or the backup
  interface if that cannot run read-only). It therefore holds every committed WAL frame, and the
  source is not written. It is written under a temporary name in the same folder and renamed when
  complete. The bridge runs only after the copy reads back as the same legacy pair.
- If the name already exists, no second copy is made and the open goes on. An earlier open made it
  and stopped before or after the bridge. Changed on 2027-01-01 (review findings F7 and F8): the entry
  is checked first. One that is not a regular file or not a valid copy refuses the open. A valid copy
  of another state of the file leads to a numbered copy, `.2` to `.9`. A new copy passes
  `PRAGMA quick_check` and the source's row counts before the rename. Since the check of that work,
  a copy also matches the source only when a digest of every row's values is the same.
- If the copy cannot be written, the open is refused with the reason and nothing is changed. A
  leftover temporary file is removed at the next open.
- Puddle never reads the copy again and never deletes it. A purge removes it with the rest of the
  home. The acceptance record says where it is and that it may be deleted by hand once the merged
  build has been used.
- Only the bridge makes a copy. An official database that gains the fork track stays openable by its
  official build (1.7), so it needs none. `migrate: false` paths never bridge and never copy.
- Tests: the copy opens as a legacy file with every row of every table. The copying leaves the main
  file and its log unchanged. A folder that cannot take the copy gives a refusal and an unbridged
  database. A stop in the middle of the copy leaves no file under the final name. A second open makes
  no second copy.

### 1.3 Recognising a legacy fork database

A file is a legacy fork database exactly when all of these hold:

- `application_id` is 0,
- `user_version` is between 53 and 67,
- `accounts` has no `command_flags` column (upstream's 053),
- the table `runtime_limits` exists (our old 053), and
- for each old fork migration m from 53 to 67, its marker exists exactly when m ≤ `user_version`.
  The markers: `runtime_limits`, `auto_continue_attempts`, `sessions.agent_model`, `projects.kind`,
  `sessions.continue_pending`, `auto_continue_redecisions`, `sessions.unattended`,
  `huddle_runtime_spawns.completed_stop`, `peer_links`, `accounts.peer_access`,
  `runtime_launch_origins`, `peer_turns`, `peer_cancel_requests`, `peer_turns.reason`, `peer_moves`.

A file with `runtime_limits` and no `command_flags` whose markers do not match is refused with a
message naming the mismatch. It is never guessed at.

A file is mixed when `application_id` is 0 and it holds `accounts.command_flags` together with any
fork marker. A pre-merge fork build that opened an official database leaves one (1.7). The classifier
names it "a fork build ran on an official database" in its refusal, never "newer than this build".
Without this rule such a file reads as an official database at 57 to 67 and is refused as newer, which
sends the owner looking for a newer build that does not exist. A repair is not part of this batch.

The single counter is frozen at 67 from the first commit of this batch. No branch may add a
single-counter 068. If one lands before step 1, it becomes fork entry 16 and the bridge range grows
with it in the same commit.

### 1.4 Every starting point

Verified by scratch experiment (2026-12-30, Windows, repository better-sqlite3, migrations from the
built tree plus upstream's 053 to 056 read with `git show`): the 19 bridge cases below were built,
opened through a simulation of 1.2 and compared with a fresh merged database on the normalised schema
(columns as sets with type, not null, default and key, plus indexes and triggers). All 19 matched, a
seeded `profiles` row survived each, and the four refusal cases were refused.

Checked again (2026-12-30, Windows, an independent scratch bridge written from this section's words,
migration lists bundled from the worktree sources and from `git archive` of 0a8fd1f0 and a2413fbd):

- Base 001 to 052 is byte-identical on both sides.
- All 21 starting points (empty, official 52 to 56 including 55, ours 53 to 67) ended equal to a fresh
  merged database. The comparison covered columns, foreign keys, indexes, triggers and the text of
  every CHECK clause. Each start held one row in every table that existed at that point (40 to 48
  tables), and every row survived with every old column unchanged.
- Stopping after every commit, then opening again: 19, 5, 12 and 19 stop points for official 52 and
  ours 67, 60 and 53. Throwing inside every transaction after its SQL ran: the same counts. None
  differed from the fresh database.
- A real process kill (child process ended inside the bridge transaction, and inside upstream 053 just
  after the bridge commit) for ours 53, 60 and 67: the file was left at the old single counter, or at
  (52, n), and the next open ended equal to the fresh database with no row lost.
- The tracks commute today. Column order differs in `sessions` and `accounts`.
- Every refusal left the main file unchanged. With committed WAL frames at `user_version` 57, a
  read-write refusal changed the main file and a read-only one did not (1.2).

| Start                       | Classified as     | Write before migrating | Ends at        | Experiment |
| --------------------------- | ----------------- | ---------------------- | -------------- | ---------- |
| empty file                  | (0, 0)            | none                   | (56, 15)       | matched    |
| official at 52              | (52, 0)           | none                   | (56, 15)       | matched    |
| official at 53              | (53, 0)           | none                   | (56, 15)       | matched    |
| official at 54              | (54, 0)           | none                   | (56, 15)       | matched    |
| official at 56              | (56, 0)           | none                   | (56, 15)       | matched    |
| ours at 53                  | legacy (52, 1)    | bridge                 | (56, 15)       | matched    |
| ours at 56                  | legacy (52, 4)    | bridge                 | (56, 15)       | matched    |
| ours at 57                  | legacy (52, 5)    | bridge                 | (56, 15)       | matched    |
| ours at 60                  | legacy (52, 8)    | bridge                 | (56, 15)       | matched    |
| ours at 67                  | legacy (52, 15)   | bridge                 | (56, 15)       | matched    |
| ours at 54, 55, 58, 59, 61 to 66 | legacy (52, n) | bridge              | (56, 15)       | matched    |
| official newer (57 and up)  | (57+, 0)          | none                   | refused        | refused    |
| merged newer upstream       | (57+, n)          | none                   | refused        | refused    |
| merged newer fork           | (u, 16+)          | none                   | refused        | refused    |
| foreign `application_id`    | none              | none                   | refused        | refused    |
| shape does not match counts | none              | none                   | refused        | refused    |
| mixed, official 53 then a pre-merge fork build | none | none        | refused        | refused    |
| mixed, official 54 or 56 then a pre-merge fork build | none | none  | refused        | refused    |

The pair is (upstream, fork). "Ends at" is this batch's ceiling. The real implementation repeats every
row as a test, adds row checks for every table, and checks that a refused file's bytes and journal
mode are unchanged.

### 1.5 Readers of the schema version

`DATABASE_SCHEMA_VERSION` keeps meaning "upstream's ceiling". Every reader that compares a database
with a ceiling compares the pair instead, through one fork helper (`db/fork/compare.ts`).

- `db/db.ts`: the seams of 1.2.
- `daemon.ts`: `databaseSchemaVersion` for update preflight returns the pair. The storage probe that
  rewrites `user_version` to itself stays as upstream wrote it, since it does not touch
  `application_id`.
- `index.ts`: still prints `HOST_CAPABILITIES.json` from `hostReleaseCapabilities`. See 1.6.
- `host/startup/huddles.ts`: classifies the file read-only through `tracks.ts` (a legacy 67 file must
  not read as "newer than 56"), uses the upstream counter for its "schema below 43" rule, and checks
  the selected release's pair.
- `updates/recovery/restart/database.ts`, `updates/checkpoints/compatibility.ts`,
  `checkpoints/requirements.ts`, `checkpoints/adoption.ts` and `checkpoints/store.ts`: compare pairs.
  A checkpoint written by this build records both counters. A checkpoint with no fork field is legacy:
  its number is read through the same read-only shape check of the same database file, never from the
  number alone, and a mismatch blocks adoption and keeps the hold.
- `updates/preflight/compatibility.ts` and `inspection.ts`: the pair, and a candidate with no fork
  metadata is refused (`database_schema_unknown`) whenever the current fork counter is above 0.
- `updates/worker/execute.ts`: requires the candidate's fork metadata.
- CLI `installation/windows/upgrade-steps.ts` and `sqlite-schema.ts`: read both header words and the
  candidate's fork metadata. If the running release has no fork metadata it is a pre-merge build, and
  the legacy comparison of 1.6 applies.
- 28 test files and helpers name `DATABASE_SCHEMA_VERSION`. Tests that mean "the newest
  schema" use the pair. Fork migration tests move to the fork track's numbers.

### 1.6 Release metadata, preflight, checkpoint, recovery, removal

- `HOST_CAPABILITIES.json` is parsed with a strict schema by older peers, so it gains no field. A new
  file `FORK_CAPABILITIES.json` beside it carries `{ format: 1, database: { upstream: 56, fork: 15 } }`.
  Merged readers require it for any candidate once the fork counter is above 0.
- The strict field `database_schema_version` in `HOST_CAPABILITIES.json` becomes
  `max(DATABASE_SCHEMA_VERSION, 67)` while upstream's ceiling is below 67. Reason: a pre-merge fork
  daemon (POSIX update coordinator) or a pre-merge CLI (Windows upgrade) compares that one number with
  `user_version` 53 to 67, and must be able to move forward through code already installed. Merged
  readers never use it when `FORK_CAPABILITIES.json` is present. The cost: an official daemon at
  upstream schema 57 to 67 (no release has one yet) would accept our candidate and our daemon would
  then refuse its database before any write. Once upstream's ceiling passes 67 the field is upstream's
  ceiling again.
- Update preflight compares pairs. The drained shutdown checkpoint records both counters, and its
  "fits the candidate ceiling" check compares pairs.
- Restart recovery reads both counters read-only, never migrates and never bridges. A legacy file is
  classified through `tracks.ts` and compared as its pair.
- Removal requires the current schema without migration on both counters. A pre-merge host is removed
  by its own pinned release, so a legacy file never reaches the merged removal phase.
- A build refuses a database whose fork counter is above its own, before any write, in every path
  above.

### 1.7 An official build with one of our databases (unsupported)

An official build cannot know the fork track. This direction is unsupported. Its risks:

- A merged database (56, 15) opened by official v0.6.4 opens, runs nothing and ignores our tables and
  columns. Our added NOT NULL columns all have defaults, so its inserts work. Fork state goes stale
  (for example a pending second decision) but is not deleted.
- A later official build with a 057 runs it and moves `user_version` to 57. Our build then refuses the
  file until the fork merges that release. If that 057 rebuilds `sessions`, `accounts`, `projects` or
  `huddle_runtime_spawns` with an explicit column list, as upstream's earlier rebuilds did, our columns
  in that table are lost: model and effort, the pending continue message, unattended, peer control,
  peer access and note, project kind, completed stop.
- An official build opening a legacy fork file at 53 to 55 believes upstream migrations ran that did
  not, runs the rest, and leaves a file our build refuses as a shape mismatch (1.3). At 56 it runs
  nothing, so the file stays a legacy fork file that our build still bridges, but the official daemon's
  own writes then fail on the columns it expects. A legacy file at 57 to 67 is refused by official
  v0.6.4 before any write. (Corrected 2026-12-30: the plan said 53 to 56 all end as a mismatch. The
  scratch run showed 56 does not.)
- Our update coordinator refuses any candidate without `FORK_CAPABILITIES.json` once the fork counter
  is above 0, so this direction is never reached through Puddle's own updates.

A pre-merge fork build with a merged database is also unsupported. A pre-merge build whose ceiling is
56 would open (56, 15) silently. Every other pre-merge build is refused: a ceiling below 56 by the
newer `user_version`, a ceiling of 57 to 67 by its first migration failing on an existing table or
column, which rolls back. The coordinator refuses these candidates for the same reason as above.
(Checked 2026-12-30 by scratch run: ceiling 67 failed on `continue_pending` with the main file
unchanged, ceiling 56 opened.)

### 1.7a A pre-merge fork build with an official database (the danger today)

This direction exists now, before any merge. A pre-merge fork build (the fork's main, integration at
ff0b330d and every test build up to it) reads an official `user_version` of 53 to 56 as its own and
runs its own later migrations. Checked 2026-12-30 by scratch run with ceiling 67:

- Official 52 is the shared base. The fork build migrates it correctly, and the merged build later
  bridges it to (56, 15). No harm.
- Official 53 becomes (67, 0) with `command_flags` and no `runtime_limits`. The fork daemon starts and
  later fails on the missing table. The merged build refuses the file (mixed, 1.3).
- Official 54 or 56: fork 057 commits (`sessions.continue_pending`), then fork 058 fails on the missing
  `auto_continue_attempts`. The file is left at (57, 0). Neither build starts.
- A pre-merge build with ceiling 60 on official 53 ends at (60, 0), mixed in the same way.

No row is deleted, but no build in this batch opens the result, and continuing a chat on that home
needs a hand repair. Rules:

- No pre-merge fork build may run against a home whose database kind is unknown. The owner's everyday
  home is such a home. The first fork build it ever meets is a merged build, whose read-only
  classification refuses an official database it cannot handle and bridges or migrates the rest.
- The test homes stay fork homes. No official release is pointed at them.
- A repair for mixed files (create the one missing fork table, then set the pair) is recorded as a
  later item. It needs its own design and experiment.

### 1.8 Rule for later merges

- An upstream migration that rebuilds, renames or drops a table or column the fork track altered or
  references (`sessions`, `accounts`, `projects`, `huddle_runtime_spawns`, `runtime_bindings`) needs a
  written review in this plan before it is merged. The review says how fork columns survive: a fork
  entry before it is not allowed (upstream runs first), so the merge either carries an adapted copy of
  that one upstream migration with a dated note, or first moves the fork columns into a fork side table.
- A new fork entry may not add a column or table name upstream might plausibly take. Fork side tables
  are preferred over new columns on upstream tables.
- The test `packages/daemon/test/db/fork/commute.test.ts` builds base 001 to 052, then applies
  upstream's track then the fork track on one scratch file and the fork track then upstream's track on
  another, and compares the normalised schema. It fails when the tracks do not commute. Its own
  self-check adds a synthetic upstream migration that rebuilds `sessions` with upstream's columns only
  and must see the comparison fail. The 2026-12-30 experiment found the two orders equal on the
  normalised schema with column order different in `sessions` and `accounts`, so no code may depend on
  column order. A test greps stores and migrations for positional `INSERT ... VALUES` or
  `SELECT *` copies on any table either track alters. Today positional inserts exist only on
  `host_result_usage`, `runtime_result_charges`, `host_memory` and `grants`, which neither track alters.
- `packages/daemon/test/db/fork/legacy-sql.test.ts` pins the sha256 of each fork entry's SQL to the
  old 053 to 067 SQL, so the bridge stays proven on the schema it restates.
- A test pins that no upstream migration writes `application_id` and no fork entry writes
  `user_version`.

### 1.9 Designs considered and not chosen

- A table for the fork counter: works, but the Windows CLI cannot read it without SQLite.
- A ledger of applied migration names: more general, but needs SQLite to read, changes more of
  upstream's `db.ts`, and its freedom to interleave is not needed.
- Renumbering our migrations above upstream's at each merge: every upstream release with a migration
  needs another bridge.
- A separate fork database file: loses the single transactions the fork relies on (a `peer_links`
  row is written in the session insert transaction, a `peer_turns` row in turn admission). SQLite does
  not make a transaction atomic across attached files in WAL mode.

## 2. Protocol numbers

### 2.1 Application protocol

Superseded for new work by [the fork protocol counter](fork-protocol-counter.md) (fork 121): the application minor is upstream's again, and fork features follow their own counter.

Upstream's minors 37 to 46 keep upstream's meaning exactly. Our 37 to 109 move to 47 to 119 in their
old order, in the preparatory commit P2 before step 1 (4.0). After step 4 the merged tree is 28.119 and the next fork minor is
120.

Upstream's, unchanged: 37 command flags, 38 last prompt time, 39 terminal history pages, redraw
encoding and ranged media, 40 predictive scrollback, 41 SSH output pacing, 42 incremental reattachment,
43 compact workspace overviews, 44 SSH worktree invalidations, 45 media thumbnails, 46 SSH bulk
forwards.

Ours, old to new:

| Old | New | Feature |
| --- | --- | --- |
| 37 | 47 | transcript retention setting |
| 38 | 48 | shared agent config setting |
| 39 | 49 | shared config apply, adopt and reset |
| 40 | 50 | shared config digests |
| 41 | 51 | `limit_reached_at` on sessions |
| 42 | 52 | migration preflight |
| 43 | 53 | auto continue settings |
| 44 | 54 | parity route and connectors check |
| 45 | 55 | transcript route |
| 46 | 56 | terminal tab view, observe without a size |
| 47 | 57 | WS transcript subscriptions |
| 48 | 58 | transcript cut flags |
| 49 | 59 | subagent transcript query |
| 50 | 60 | `pending_prompt` and the agent-prompt message |
| 51 | 61 | prompt answer route |
| 52 | 62 | chat attachments |
| 53 | 63 | session model and effort |
| 54 | 64 | agent settings route |
| 55 | 65 | project kind and chat projects |
| 56 | 66 | account usage from the last reading |
| 57 | 67 | host-control Shut down |
| 58 | 68 | Windows: long first prompt refused |
| 59 | 69 | Windows: `unsafe_repository` |
| 60 | 70 | host `platform` and `osBuild` |
| 61 | 71 | Windows: `source_stranded` |
| 62 | 72 | proven host control on Windows |
| 63 | 73 | lean worktree list |
| 64 | 74 | Shut down on native Windows |
| 65 | 75 | `supervisor_left` |
| 66 | 76 | migrate sends the continue message |
| 67 | 77 | `account_switching` |
| 68 | 78 | `continue_sha256` on `resumed` |
| 69 | 79 | migrate continues a running turn |
| 70 | 80 | preflight `account_id` and `folder_trust` |
| 71 | 81 | `limit_model` on transcript errors |
| 72 | 82 | `agent_usage` per account |
| 73 | 83 | login watch |
| 74 | 84 | `account_import` hint |
| 75 | 85 | `single_account` note |
| 76 | 86 | `skip_downgrade_check` |
| 77 | 87 | Claude app export imports |
| 78 | 88 | Claude app archive reads |
| 79 | 89 | past-chat search |
| 80 | 90 | past-chat links |
| 81 | 91 | desktop project `reveal` |
| 82 | 92 | `historySkill` setting |
| 83 | 93 | local agent history routes |
| 84 | 94 | history skill report |
| 85 | 95 | continue preflight |
| 86 | 96 | continue operation |
| 87 | 97 | project memory |
| 88 | 98 | artifact chats |
| 89 | 99 | huddle folder trust refusal |
| 90 | 100 | huddle `permissions` editor |
| 91 | 101 | `stop-completed` cleanup policy |
| 92 | 102 | `quietPaging` huddle capability |
| 93 | 103 | latest run read |
| 94 | 104 | `effort_unsupported` |
| 95 | 105 | peer owner settings |
| 96 | 106 | local agent peer routes |
| 97 | 107 | model and effort on spawn options |
| 98 | 108 | peer start |
| 99 | 109 | peer asks |
| 100 | 110 | peer chat settings and stop |
| 101 | 111 | peer relays and reports |
| 102 | 112 | peer ask reason |
| 103 | 113 | efforts `ultra` and `persistent`, Codex catalogue |
| 104 | 114 | `peer_prompt_unsent` |
| 105 | 115 | `permission_needed` reason |
| 106 | 116 | peer hand-back |
| 107 | 117 | peer move |
| 108 | 118 | peer move note |
| 109 | 119 | transcript `recap` entry |

### 2.2 Where the numbers are written

Superseded for new work by [the fork protocol counter](fork-protocol-counter.md) (fork 121): the application minor is upstream's again, and fork features follow their own counter.

`git grep` at ff0b330d finds the pattern `28.37` to `28.109` on 2,087 lines in 438 files outside the
archived changelogs (this count includes some unrelated numbers), and `minor: 37` to `minor: 109`
objects in 114 files. Most are in `web/src` (89 files), `web/test` (69), `daemon/src` (65),
`daemon/test` (60), `shared/src` (52) and `shared/test` (42). The places:

- `shared/src/protocol.ts`: the 73 comment lines and `PROTOCOL_VERSION`.
- every `supportsApplicationFeature` floor and every `{ major: 28, minor: n }` constant in web, cli,
  daemon, desktop and connector.
- `packages/shared/PROTOCOL.md` entries, SPEC.md, CLAUDE.md, `docs/windows.md`, the roadmap and
  acceptance documents, CHANGELOG lines, code comments of the form "(28.79)".
- tests that assert `PROTOCOL_VERSION`, gate tests and preview fixtures.
- `RELEASE_PROTOCOLS` in `cli/src/lib/installation/component-versions.ts`: no fork entry exists, so
  nothing moves there.

The rewrite is one scripted pass in the preparatory commit P2 (4.0), before any upstream number is in
the tree, so every 37 to 109 it touches is ours. It rewrites only protocol contexts (`28.n`,
`minor: n` beside `major: 28`, "application 28.n"). The diff is reviewed by hand for false matches,
and a test lists every floor constant and checks each against the table above.

Forms the pattern misses (checked 2026-12-30), which the pass must also cover:

- an object split over lines, `major: 28,` then `minor: 46,` (`web/src/features/terminal/Terminal.tsx`),
- a bare number used to build a version, `const FEATURE_MINOR = 84` with
  `` `?protocol=28.${FEATURE_MINOR - 1}` `` (`web/test/dev/history-skill.mjs`). A grep for
  `_MINOR` constants and for `28.${` finds the rest.

No direct `.minor >= n` comparison on the application protocol uses 37 to 109 today, so the seam in
`supportsApplicationFeature` covers every gate.

Records (added by the lead, 2026-12-30). The pass also rewrites the numbers in `docs/acceptance/`,
`docs/reports/` and `docs/roadmap/`, so one number means one thing everywhere in the tree. Those
documents also record what a build reported on a past date. Each of them that holds a rewritten number
gains one dated line near its top. The line says that fork application minors 37 to 109 became 47 to
119 on 2026-12-30, that numbers written before that date were rewritten in place, and that a build
named in an earlier entry reported the old number, ten lower. Archived changelogs are not touched.

### 2.3 What each side sees

Superseded for new work by [the fork protocol counter](fork-protocol-counter.md) (fork 121): the application minor is upstream's again, and fork features follow their own counter.

- An official client (floors 28.37 to 28.46) against a merged daemon (28.119) sees upstream's features
  present, which they are after step 4. It never asks for fork features. Correct.
- A pre-merge fork frontend (28.47 to 28.109, old meanings) against a merged daemon: every old floor
  is at most 109, and the merged daemon has every fork feature. Correct.
- A merged frontend against a pre-merge fork daemon (28.47 to 28.109): fork features that moved to 110
  or above read as missing and are hidden, a safe degrade. Upstream floors 37 to 46 would read as
  present, which is false. Example: the merged web would request `overview=list` from a 28.109 daemon,
  receive a plain array and fail to load the workspace. So `supportsApplicationFeature` gains one seam
  call into a fork module: for major 28, a peer minor from 47 to 118 does not imply a floor from 37 to
  46. The same function guards the daemon's checks of clients, so a pre-merge client gets no
  upstream-shaped messages either. Merged builds are 119 or above.
- A pre-merge fork daemon at 28.37 to 28.46 (early December test builds) cannot be told apart from an
  official one by its number. Those builds are superseded in the kept test home. The risk is recorded,
  not fixed.
- Between the preparatory commit and step 4 the tree says 28.119 but lacks upstream's 38 to 46. No
  build from an intermediate commit may meet an official client. The same holds for our own later
  builds (checked 2026-12-30): the seam treats 119 as merged, so a step 4 frontend that meets a daemon
  built after P2 and before step 4 asks it for `overview=list` and fails to load the workspace. So no
  build from P2 to the end of step 3 is installed on any host or test home. The first installable test
  build is the one after step 4.

### 2.4 Runtime protocol

Decision: the merged runtime protocol is 1.4, meaning upstream's 1.3 plus our 1.3. Reason: upstream's
launcher refuses command flags unless the selected runtime is 1.3 or later
(`runtime/lifecycle/launcher.ts`). A pre-merge fork runtime is also 1.3 but its strict launch schema
has no `command_args`, and on POSIX a daemon upgrade may leave the runtime default on the old release.
The launcher's check moves behind a one-line fork helper that requires 1.4. Live owners recorded at
1.3 keep working, because compatibility compares the major.

Checked 2026-12-30: upstream's check applies to almost every Codex launch, not only to accounts with
custom flags. `AccountStore.commandFlags` returns `--disable tui_workspace` for Codex when the profile
has stored no default, so `command_args` is non-empty for every such launch. With a 1.4 floor, every
Codex launch and resume is refused while the selected runtime is still a pre-merge 1.3 release (for
example after `puddle upgrade daemon` alone on POSIX). Decision: the built-in Codex default is added to
a launch only when the selected runtime is 1.4 or later. Flags the owner stored keep the refusal with
its clear message. Test: with a 1.3 runtime selected and no stored flags, a Codex launch carries no
`command_args` and starts. Not verified: that `--disable tui_workspace` is accepted by every Codex
version the fork supports, including on Windows. The fork never adds another runtime minor:
fork runtime features use the existing capability files (`RUNTIME_AGENT_CAPABILITIES.json`). The next
upstream runtime minor will collide with 1.4 and is reviewed at that merge.

### 2.5 A second counter for fork features

Designed on 2027-01-01 in [the fork protocol counter](fork-protocol-counter.md) and built as fork 121.
Decision: the application minor returns to the merged upstream minor (28.46), later merges take
upstream's minors unchanged, and fork features move to a separate fork counter reported as
`protocol.fork` and in `FORK_CAPABILITIES.json`. Fork feature n keeps its number (28.86 becomes fork
86), and the introduction takes fork 121. Readers normalise a peer where they parse it, and
upstream's gates stay unchanged but fail safe on a peer that was not normalised. It should land
before the first merged test build (0.6.1000) is made. The runtime protocol waits for the next
upstream runtime minor.

## 3. Version and build identity

- The merged tree carries upstream's package versions, 0.6.4 after step 3 (the fork never changed
  them). Steps 1 and 2 carry 0.5.13 and 0.6.2.
- `RELEASE_PROTOCOLS` stays upstream's, entries 0.5.12 to 0.6.4 included. It records published
  releases only. Fork test builds are never added.
- Test builds 0.5.12 to 0.5.29 reused version strings that official releases also took (0.5.12,
  0.5.13), with fork protocols. The merged CLI's inventory may show an old 0.5.12 or 0.5.13 test tree
  with an official protocol. This is display only.
- From the first merged test build the lead names test builds 0.6.1000, 0.6.1001 and so on. Reasons:
  each sorts above 0.5.29, so it installs over the kept test home, never equals an official version,
  and sorts above every plausible official 0.6.x, so an official 0.6.x is never offered as an update to
  it. At the merge that brings 0.7.0 the line becomes 0.7.1000.
- Test builds keep `PUDDLE_REPO_SLUG` and `PUDDLE_REPO` unset (or set to the fork), so no build polls
  the official releases and no host catalogue offers an official update.
- Upstream's display label (`scripts/lib/build-version.mjs`) is `<nearest v tag>+<commit>`. This clone
  holds tags only to v0.5.11, so merged builds will show `0.5.11+<commit>` while `VERSION` says
  0.6.1000. That is presentation only, and release identity reads `VERSION`. The lead may add local
  tags v0.5.12 to v0.6.4 on upstream's release commits (no push) to make the label closer. This plan
  does not do it.
- A build left at the package version 0.6.4 collides with upstream's release ledger (checked
  2026-12-30): `componentProtocolForVersion('0.6.4')` returns 28.46 from `RELEASE_PROTOCOLS` before it
  looks at the running build, so the CLI inventory records such a desktop as an official 28.46.
- Corrected 2026-12-31. The CLI asks every launch and install for the host release it pins, its own
  package version, and both installers refuse an archive of another release (`install.sh` says
  "staged version mismatch", the Windows installer names both releases). So a `puddle launch
  --tarball` or `puddle install daemon --tarball` of this tree takes only a 0.6.4 archive, and the
  first archive of the Windows e2e list is 0.6.4. A test build for a test home is a host archive of
  0.6.1000 or later, installed with `puddle upgrade daemon --tarball`, which takes the release from
  the archive's name. The e2e upgrade archive is 0.6.1000 or later too. The CLI and the desktop
  run from the worktree at 0.6.4 and are not packaged in this batch: `build-cli-tarball.mjs` keeps
  requiring the package version, and no standalone CLI or desktop archive leaves the worktree. The
  ledger's 28.46 for 0.6.4 can then reach only the inventory line of a CLI or desktop built here,
  never an installed host component. No build refuses 0.6.4, because the e2e list needs it.
- `install.sh` now compares `--version` output with `BUILD_VERSION`. The Windows smoke check
  (`cli/src/lib/installation/windows/smoke.ts`) still expects `VERSION` and must read `BUILD_VERSION`
  the same way, or every Windows install of a merged build fails its smoke test (step 4).

## 4. The four merges

### 4.0 Preparatory commits, before step 1

- P1 `feat(db): give the fork its own migration track`: 1.1 to 1.8, failing first (the legacy 67 case
  fails once upstream's index ends at 52 and before the bridge exists), with
  `db/migrations/index.ts` returned to the base's text. After P1 upstream's 053 merges into the index
  without a conflict.
- P2 `refactor(protocol): move fork minors above upstream's`: 2.1 to 2.3 with PROTOCOL.md, SPEC,
  CLAUDE.md and the schema tests in the same commit. Failing first: the gap rule test (a 28.109 peer
  must not support a 28.43 floor) fails before the seam.

### 4.1 Step 1: v0.5.13 (229c2813)

Upstream: configurable agent flags (migration 053, application 28.37, runtime `command_args`),
embedded terminal file links, release v0.5.12.

Conflicts at ff0b330d (15): CHANGELOG.md, CLAUDE.md, `codex/lifecycle/fork-viewer.ts`,
`db/migrations/index.ts` (gone after P1), `db/stores/accounts.ts`, `http/routes/profiles.ts`,
`runtime/execution/agent.ts`, `sessions/service.ts`, `test/runtime/lifecycle/agent-launch.test.ts`,
PROTOCOL.md, `protocol.ts`, `shared/test/api.test.ts`, `web/package.json`, `settings/sections/accounts.tsx`,
`terminal/Terminal.tsx`.

Rules:

- Launch options (`sessions/service.ts`, `runtime/execution/agent.ts`, `fork-viewer.ts`): both. Our
  launch options (model, effort, unattended environment, continue message) and upstream's
  `commandArgs` are both carried. Codex's viewer keeps upstream's prefix argument shape.
- Accounts store and profiles route: both. Upstream's `command_flags` column and
  `agent_command_defaults` table beside our peer access and note.
- Settings, accounts: upstream's command flags dialog joins the account row beside our peer fields.
- Terminal.tsx: upstream's embedded file links plus our terminal and chat behaviour.
- `web/package.json`: script entries joined, ours plus upstream's longer `test:preview`.
- Runtime protocol 1.4 and its launcher helper (2.4), in the merge commit.

Semantic conflicts with no textual conflict:

- Runtime 1.3 on both sides (2.4).
- Command flags against "a continued chat starts in the account's own mode": flags are resolved for
  the target account at every launch, including a switch, never carried from the source account.
  Upstream already refuses permission and identity flags (`managedOptions`). Puddle itself still never
  adds a permission mode.
- Command flags against session model and effort. Decision (2026-12-30): when a session has an
  explicit model or effort, the launch removes `--model` and `--effort` (and Codex's model options)
  from that launch's command flags. The stored flags do not change. Reason: two values for one option
  depend on the CLI's own last-wins rule, which this batch cannot verify without running a real CLI.
  Tests: a session with model X and account flags `--model Y` launches with X only, in the switch
  path too.
- Antigravity has no upstream managed list. A fork list in its adapter folder refuses its permission
  and identity flags. Upstream validates in `shared/api/agents/command-flags.ts`, which the web dialog
  also runs, so the profiles route must call the adapter's list as well before it stores flags.
- Command flags against Codex remote resumes (checked 2026-12-30). Upstream's Codex managed list
  refuses the bypass, sandbox, approval, `--remote` and `--cd` options and some `-c` keys. It allows
  `--add-dir`, `--approve-for-me` (alias `--not-so-yolo`) and the `-c` keys `approvals_reviewer`,
  `sandbox_workspace_write` and `network`. The fork's K25 reading of Codex 0.154 and later
  (`agents/codex/permissions.ts`) counts each of these as a permission override that makes a remote
  TUI refuse a resume or fork. A stored `--add-dir` would then stop a Codex chat from being continued.
  Rule: user flags for Codex go through `withoutRemotePermissionArgs` on every remote launch, as the
  fork's own arguments do, and the fork's validation refuses those options so the dialog says so
  before saving. Test: an account with `--add-dir /x` resumes a remote Codex 0.154 chat with no
  `--add-dir` in its argument list.
- Upstream also sends the built-in Codex default `--disable tui_workspace` (2.4).

### 4.2 Step 2: v0.6.2 (9f9d74e7)

Upstream: the v0.6.0 workspace chrome (left tool rail and `ToolCanvas`, Project Dock and
`ProjectSwitcher`, sidebar placement and alignment, session status bar, session actions on the
sidebar rail, wallpapers, appearance presets, translucent panels), v0.6.1 session search and bulk
selection, v0.6.2 presets and toolbar.

Conflicts at ff0b330d (38, of which 23 are new against step 1): SPEC.md, Dashboard.tsx,
LocalPhonePane.tsx, PhoneTerminalBar.tsx, appearance.tsx, ShellLayout.tsx,
use-waiting-notifications.ts, Workspace.tsx, PaneLeaf.tsx, PaneTabStrip.tsx, CollapsedSessionsRail.tsx,
SessionList.tsx, SessionRow.tsx, project-controls.tsx, NavigatorSidebar.tsx, client-settings.ts,
settings-sync-manifest.ts, and the browser checks browser.mjs, header-menus.mjs, host-appearance.mjs,
window-transfer.mjs, workspace-motion.mjs, project-catalogue.browser.mjs.

Rules:

- UI files take upstream's shape and put our controls back where section 5 places them, through the
  smallest seam (a component import and one element).
- Settings keys: both sets in `client-settings.ts` and the sync manifest. Our keys keep their names.
- Notifications (`use-waiting-notifications.ts`): upstream's session alerts plus our chat attention.
- Browser checks: both assertions. A check that asserted the old chrome is updated to the new
  chrome, never deleted.
- Upstream deleted `island-resize-edges.tsx`, `IslandSeparator.tsx`, `workspace-title.ts`,
  `PhoneSessionArchive.tsx` and `ripple-setting.tsx`. Any fork import of them moves to upstream's
  replacement.

Semantic conflicts:

- Session search (sidebar filter of live rows) against our history search (past chats in the palette
  and chat project home): both stay, with different scopes. The sidebar keeps upstream's control. The
  palette keeps ours.
- Bulk selection against our guards: bulk archive and stop go through the same daemon routes, so a
  chat mid-switch, a peer child or a huddle spawn keeps its refusals. Test: a bulk archive of a
  session with `account_switching` set is refused for that session only.
- HUMANS.md changed (islands borderless except sidebar panels and panes, resize grips, host accent on
  backgrounds only). Every fork surface follows it.

### 4.3 Step 3: v0.6.4 (b3db9b4a)

Upstream: v0.6.3 history and storage notices, migrations 054 to 056, reboot recovery, SSH pacing and
bulk forwards, bundled workspace start reads, compact SSH session summaries, thumbnails, application
28.38 to 28.46.

New conflicts against ff0b330d (27 beyond step 2): `cli/test/helpers/fake-ssh.mjs`,
`claude-code/index.ts`, `codex/rollout.ts`, `gemini-cli/history.ts`, `gemini-cli/index.ts`,
`daemon.ts`, `http/routes/sessions.ts`, `runtime/controller/terminals.ts`, `runtime/host.ts`,
`runtime/index.ts`, `ws/gateway.ts`, `test/helpers/runtime-database.ts`, `ws-gateway-output.test.ts`,
`controller/recovery.test.ts`, `terminal-gateway.test.ts`, `shared/api/agents/sessions.ts`,
`shared/index.ts`, `ws/messages.ts`, `HtmlPreview.tsx`, `MarkdownPreview.tsx`, `StorageBanner.tsx`
(deleted upstream, now `StorageToast.tsx`), `queries.ts`, `worktree-queries.ts`, `ws.ts`,
`file-editor-settings.mjs`, `session-events.test.ts`, `ws-manager.test.ts`.

Rules:

- Shared schemas: both fields. Session rows gain `last_prompt_at` beside ours.
- `daemon.ts` boot: upstream's reboot resume loop first, then our boot work (see below).
- `runtime/host.ts`, `runtime/index.ts`: upstream's `stopForSignal` plus our Windows `shutdown`
  request, which calls `stop()`, never `stopForSignal`.
- WS gateway and terminals: upstream's pacing and redraw plus our transcript subscriptions and
  observe attaches.
- StorageBanner: upstream's deletion wins. Our changes move into `StorageToast.tsx`.
- Upstream's migrations 054 to 056 merge into the untouched index.

Semantic conflicts:

- Reboot recovery against Shut down: our Shut down promises that stopped sessions never come back at
  a boot. Upstream excludes runtimes with a stop request, and Shut down records one. Test: a session
  stopped by Shut down, then a changed boot id, is not resumed.
- Reboot recovery against auto continue: a session with a pending second decision and a reboot
  resume mark is launched once. Reboot resume runs first, and the coordinator must see the running
  session and skip. Test with injected boot ids and a due second decision.
- Reboot recovery against the kept continue message and unattended chats: a reboot resume goes
  through `SessionService.resume`, so it sends a kept continue message once and puts the unattended
  environment in place, exactly as a boot auto-resume does today. Test both.
- Reboot recovery against the Windows supervisor: see 6.
- Paced SSH traffic against our chat stream: pacing applies only to paced terminal output, so the
  transcript subscription is unpaced. Chat attachments use `/api/worktrees/:sid/upload`, which
  upstream treats as bulk and paces while the owner types in a terminal. Accepted as upstream's
  intent. Test: a transcript change reaches a paced SSH viewer while bulk traffic is queued.
- Bundled start read against our chat and peer queries. `compactSessions` sends only scalar cells,
  and its `columns` are an enum of session keys. Our `peer` and `pending_prompt` are objects, and our
  keys are unknown to an official client's enum. Decision (2026-12-30): `overview=list` keeps exactly
  upstream's columns and cells, our keys left out. The fork web asks for an opt-in projection that
  adds our columns with object cells as JSON text, or keeps the full list until that exists. Reason:
  official clients parse this shape strictly. The compact list also blanks `agent_session_ref` and
  `conversation_id`, so chat, history and peer views must not read those from the list cache. Tests:
  a session with a pending prompt and a peer link round-trips through the overview, and an official
  shaped parse of our `overview=list` reply succeeds.

### 4.4 Step 4: the head (a2413fbd)

Upstream: native agent capabilities in place of release cutoffs (deletes `lifecycle-version.ts` and
`version-cache.ts`), agent panes that open at once, launch admission fixes, source builds and
installs, display build versions, Unicode maths, the documentation reorganisation.

New conflicts against ff0b330d (35 beyond step 3): `.prettierignore`, `phases/phase-7-agents.md`,
root and daemon `package.json`, `claude-code/control.ts`, `headless.ts`, `share.ts`,
`codex/launch.ts`, `codex/lifecycle.ts`, `gemini-cli/control.ts`, `headless.ts`,
`agents/lifecycle-version.ts`, `agents/version-cache.ts`, `daemon/src/index.ts`,
`puddlang/service.ts`, `runtime/huddle/lifecycle/launch.ts`, `runtime/lifecycle/launcher.ts`,
`runtime/resources/host/bootstrap.ts`, `sessions/migration/service.ts`, `worktrees/manager.ts`, the
tests `claude-code/jobs`, `codex/launch`, `lifecycle-version`, `agent-mode-migration`,
`default-base-migration`, `huddle-migration`, `helpers/agents/codex.ts`, `provider-status`,
`launcher.test.ts`, and `shared/huddle/authoring/testing.ts`, `shared/node/security.ts`,
`NewSessionDialog.tsx`, `build-cli-tarball.mjs`, `build-tarball.mjs`, `test-cli-tarball.mjs`.

Rules:

- `lifecycle-version.ts` and `version-cache.ts`: upstream's deletion wins. Upstream's adapters lose
  their release cutoffs. The fork still needs a bounded cached probe for Antigravity's floors, Codex
  remote permissions and K23, with the Windows 10 second bound. That code moves to a fork-owned module
  at the `agents/` root (for example `agents/cli-version.ts`), never back to the deleted paths.
  Fork files that import the deleted modules show no conflict and break only at typecheck (checked
  2026-12-30): `antigravity/headless.ts`, `antigravity/launch.ts`, `antigravity/login.ts`,
  `codex/permissions.ts` and the tests `claude-code/agent-view.test.ts`, `gemini-trust.test.ts` and
  `history/launch-unchanged.test.ts`. `packages/daemon/test/windows-gate.txt` names
  `agents/lifecycle-version.test.ts`, which upstream deletes. The fork module's own test replaces that
  entry in the same commit, and the lint check of the gate lists is run before the commit.
- `shared/src/huddle/authoring/testing.ts` is generated by `scripts/build-huddle-testing.mjs`. Its
  conflict is resolved by regenerating it from the merged sources and running the script with
  `--check`, never by editing the bundle.
- `sessions/migration/service.ts` (our switch is built on it) and the launcher: upstream's launch
  guard and admission shape, our switch steps put back through calls into our modules.
- `build-tarball.mjs`: our Windows zip path plus upstream's `BUILD_VERSION`.
- Root and daemon `package.json`: script entries joined (upstream's `node --test` step and
  `write-build-version.mjs`, ours as they are).
- Migration tests: rows hold both sides' columns. Fork-only columns come from the fork track.
- Docs: section 7.

Semantic conflicts:

- Native capabilities against our Claude Code adapter. Upstream removes `checkLifecycleSupport` and
  always installs the turn hooks. Our probe passed the agent view variable to `claude --version`. With
  the probe gone, the agent view variable must still reach every launch and resume (it is set in our
  launch environment). Tests: the launch environment of a launch, a resume and a switch each hold it,
  and model and effort survive a switch.
- `foregroundProbe` (new) runs `execFile(binary)` with no shell. On Windows an npm shim cannot be run
  that way. It must go through our `execAgent` (`agents/agent-process.ts`) with its Windows bound.
- Agent panes open at once against chat mode: upstream's `AgentLaunch` inserts a draft into the new
  terminal when ready, and our composer keeps pending messages until delivery. One owner per session:
  chat view uses our composer, terminal view uses `AgentLaunch`, never both. Test: a first message
  typed before ready is delivered exactly once in each view.
- Launch admission waits against our switch and auto continue: our switch relaunch goes through the
  same admission. Upstream's recheck of exact prepared ownership after memory admission must also
  recheck our switch fence. Tests: upstream's admission tests plus our W and K switch tests.
- Source builds against our Windows installer (6).

## 5. Fork controls in upstream's chrome

Read against upstream's HUMANS.md: borderless islands except sidebar panels and panes, restrained fill
on hover, resize grips in the gutter, host accent on backgrounds and highlights only.

- Chat and terminal toggle: stays in the pane tab strip (`PaneTabStrip.tsx`) beside upstream's pane
  actions, because it changes what the pane shows.
- Composer: stays inside `ChatPane`, which is the pane's content. Upstream's `AgentLaunch` draft is
  for terminal view only (4.4).
- "Continue on" and the move dialog: in the session actions, which upstream moved to the sidebar rail
  (`SessionActions.tsx` through the rail menu), and from the limit notice.
- Limit notice: stays in `ChatPane`. In terminal view the limit shows as a mark, as it does today on
  `SessionRow`. The same mark goes on `CollapsedSessionDot`, which both upstream's collapsed rail and
  its session status bar draw. (Corrected 2026-12-30: the plan put the notice into
  `SessionStatusBar.tsx` as a status of the open session. That component is a strip of session dots
  and project labels for docked sidebar positions, with no per-session text or action, so it can only
  carry a mark. "Continue on" stays in the session actions.)
- Auto continue's setting: Settings, Sessions, as now. Upstream adds no equivalent.
- Shut down: the host identity menu (`IdentityMenuContent`, which upstream kept), Settings, Host, and
  the palette. Its dialog is unchanged and opens at once.
- Account menu usage rows: the profile panel (`ProfilePanel.tsx`), which upstream barely changed.
- Memory: the project context menu, which upstream now also opens from `ProjectSwitcher` and the
  sidebar. One item in each.
- History search: the palette and the chat project home. Upstream's session search stays in
  `SessionListControls.tsx`. Both stay (4.2).
- Artifacts panel: a tool in upstream's left tool rail (`CanvasRail.tsx` and `ToolCanvas.tsx`),
  beside Files, Search, Changes, Worktrees and Sessions, because the rail now holds every navigator.
  Upstream derives the open tool from `ui_state.sidebar_mode` and the two collapsed flags, and
  `sidebar_mode` is a strict enum that older peers and desktop snapshots parse. So the Artifacts tool
  keeps the fork's window-local choice (`artifacts/artifacts-choice.ts`) and never adds a
  `sidebar_mode` value (checked 2026-12-30).
- Peers view: stays in `ChatPane`. Its Settings section stays in Settings, Sessions.
- Phone layout: upstream's `PhoneSessions.tsx` replaces our phone session archive list. Our
  `LocalPhonePane.tsx` terminal and chat toggle and our `PhoneTerminalBar.tsx` keys are put back on
  upstream's phone workspace.

Where upstream now does what ours did, upstream's control stays: bulk selection, session search in
the sidebar, StorageToast. No fork control duplicates them.

His UI rules apply to every placement: each popup opens at once at its final height in a pending
state, nothing polls or arms a timer while nothing is open. `perf-popups.mjs`, `perf-focus.mjs`,
`perf-dialogs.mjs` and `shutdown.mjs` keep passing, with `perf-popups.mjs` last.

## 6. Windows

- Reboot recovery and boot identity: the fork already reads a Windows boot identity
  (`shared/src/node/installation/boot.ts`), and our launcher records `boot_id`. Upstream's changed-boot
  branch (a retained running state with a live agent pid) works as is. Its second branch (an exited
  owner with a SIGTERM record) is POSIX only: Windows owners are stopped through our `shutdown`
  request, which is a deliberate stop and must not leave reboot evidence. Step 3 runs the reconcile
  tests on Windows with injected boot ids and adds a test that a Windows `shutdown` request writes no
  `signal-shutdown.json`.
- Source builds and installs (`puddle build`, source `install`): upstream's tarball build refuses
  win32 and our Windows hosts install from zips. Left off on Windows in this batch: the commands refuse
  on a Windows client and for a Windows host with a clear message. Recorded in
  `docs/acceptance/integration.md`.
- Paced SSH traffic: terminal pacing is the same code on every OS. Bulk forwards need a Unix socket
  path without a colon, so on a Windows client the bulk channel never starts and requests use the
  primary tunnel (upstream's own fallback). Left off on Windows clients with that reason. A test checks
  that the fallback raises no error and leaves no temporary directory. Checked 2026-12-30: upstream
  reaches that fallback only after `mkdtemp` in the temporary folder, whose Windows path holds a colon,
  and it tries again every two minutes while the frontend uses the tunnel. The port skips the attempt
  on win32 before `mkdtemp`, so an idle Windows frontend creates nothing in the background.
- Terminal paths with spaces and Unicode: upstream's parser is for POSIX paths. The fork has no
  Windows drive path links today. Left as POSIX only, recorded.
- Display build versions: `scripts/lib/build-version.mjs` runs `git` and needs `windowsHide`. The
  Windows smoke check must read `BUILD_VERSION` (3). Ported in step 4.
- Native agent capabilities: `foregroundProbe` goes through `execAgent` on Windows (4.4).
- Media thumbnails spawn `pdftoppm` or `ffmpeg` when present. They need `windowsHide` and must fall
  back when the tool is missing.
- `windowsHide`: `pnpm lint` (`scripts/check-windows-hide.mjs`) names every upstream spawn without it.
  A first grep found spawns in `foreground-probe.ts`, `bulk-forward.ts`, `build-version.mjs` and the
  new source build code. Each fix adds the option, or the exemption comment where the path is POSIX
  only.
- `AGENTS.md` is a symlink. With `core.symlinks` false it checks out as a one-line text file. Nothing
  to do.
- Every upstream daemon, cli or connector test file added in the range is run on Windows. One that
  passes joins its gate list. One that fails because its feature is not ported goes under "Outside the
  Windows gate" in `docs/acceptance/integration.md` with a one-line reason. Upstream adds 1 such file
  in step 1, none in step 2, 5 in step 3 and 5 in step 4.

## 7. Documents

- Steps 1 to 3: SPEC.md, CLAUDE.md and PROTOCOL.md conflicts are resolved in place, both sides' text.
- Step 4: upstream's new layout is the base.
  - SPEC.md becomes upstream's index. Our additions (base 4,166 lines to ours 6,397) go to fork-owned
    topic files under `docs/spec/<area>/` (for example `docs/spec/sessions/chat.md`,
    `docs/spec/sessions/accounts.md`, `docs/spec/host/shutdown.md`, `docs/spec/host/windows-native.md`,
    `docs/spec/sessions/peers.md`, `docs/spec/workspace/history.md`), each linked by one line in the
    index section it belongs to. Base paragraphs the fork changed are changed again in upstream's topic
    file that now holds them. The method: classify each hunk of `git diff 0a8fd1f0 ff0b330d -- SPEC.md`
    as an addition or a change of base text.
  - CLAUDE.md becomes upstream's 58 lines. Our map entries and commands join its table and command
    list in as few lines as possible (Windows gates, harness commands, the fork feature folders). Our
    conventions move to fork-owned notes under `docs/engineering/` (one per area: chat and accounts,
    Shut down, memory and history, artifacts, peers, Windows), each linked by one table row. Nothing
    the code contradicts is carried.
  - PROTOCOL.md becomes upstream's rule file. Our application and runtime entries go to one
    fork-owned history file `packages/shared/protocol/fork.md`, newest first, linked by one line from
    PROTOCOL.md and from RUNTIME_PROTOCOL.md. The lead's working rules must then name that file.
  - Acceptance records move into topic folders: `docs/acceptance/workspace/` (chat-mode,
    memory-and-history, artifacts-and-schedules, responsiveness, peer-agents) and
    `docs/acceptance/host/` (account-switching, shutdown, windows-native). `integration.md` stays where
    it is until this batch ends, because the lead's tools cite it.
  - Plans stay in `docs/roadmap/` (they hold open items and deviation logs). `docs/windows.md` moves
    to `docs/engineering/host/windows-native.md`. The name keeps "native" because upstream's "windows"
    documents are about desktop windows. `docs/reports/` moves to `docs/history/reports/`.
  - `docs/README.md` lists every fork document.
  - Tests and scripts that read a document by its path move with it in the same commit (added by the
    lead, 2026-12-30). Known readers: `packages/daemon/test/peers/acceptance-gates.test.ts`,
    `scripts/check-windows-gates.mjs`, `scripts/lib/windows-gates/check.mjs`,
    `scripts/acceptance/account-switching.mjs` and `scripts/acceptance/history-worker-systemd.mjs`. A
    grep for `docs/` under `packages/*/test`, `packages/*/src` and `scripts/` finds any other.
- CHANGELOG: one `[Unreleased]` under the shared headings and categories. In each category upstream's
  lines come first as upstream wrote them, then ours. Upstream's archived changelogs follow upstream's
  renames. The fork never released, so all our lines stay in `[Unreleased]`.

## 8. Risks, order of work and the adversarial check

### 8.1 Risks, worst first

1. A chat cannot be continued after the bridge: covered by 1.4 and the row checks, and by the
   adversarial check.
2. A pre-merge fork build meets an official database and mixes it (1.7a). This can happen before
   step 1. Covered only by the rule that no pre-merge build runs on a home of unknown kind.
3. A Codex chat cannot be continued: a stored flag breaks remote resumes, or a 1.3 runtime refuses
   every Codex launch (2.4, 4.1).
4. A double launch of one conversation at boot (reboot resume with auto continue).
5. A Shut down undone by reboot resume.
6. The merged web against a pre-merge or intermediate daemon fails to load the workspace (2.3).
7. The compact overview breaks on our object fields (4.3).
8. A pre-merge fork daemon cannot approve its upgrade to the merged build (1.6).
9. Windows installs fail their smoke test on the display label (3).
10. Docs drift in the step 4 relocation.

### 8.2 Order inside each step

1. Read upstream's changelog for the range, the commit list and `git merge-tree` against the current
   tip.
2. Write any decision this plan does not hold as a dated note in "Decisions taken while merging"
   below, before resolving that conflict.
3. `git merge --no-ff --no-commit <commit>`.
4. Resolve in this order: shared schemas and protocol, database, daemon, cli and connector, web,
   tests, docs.
5. On Windows `pnpm typecheck`, `pnpm lint`, `pnpm build`, exit 0 each. The same through the Linux
   clone.
6. Tests (1) of the brief: every conflicted test file, every test file upstream added or changed in
   the range (`git diff --name-only --diff-filter=AM <previous> <step>` filtered to test files), and
   every fork test that imports a changed module. Windows and Linux.
7. Commit once, `merge(upstream): <release>`, with the conflict groups and decisions in the body.
8. Browser checks in WSL, `perf-popups.mjs` last, then the whole Windows daemon gate once, compared
   with the ff0b330d baseline. Repairs are their own commits.
9. If a step cannot be finished, `git merge --abort` and report blocked.

### 8.3 Adversarial check at the end

Try to break, and report counts:

- Open a database written by the pre-merge build at ff0b330d with rows in every fork table (a chat
  with a kept continue message, peer links, turns and moves, auto continue claims and second decisions,
  accounts with peer access, a chat project, a huddle spawn) and an official v0.6.4 database with rows
  in upstream's new columns. Compare every row of every table before and after, apart from added
  columns.
- Kill the process between the bridge commit and the first migration, then open again.
- Open with uncheckpointed WAL frames holding the newest page 1.
- Run the read-only paths (startup huddles, restart recovery, Windows raw reader) on a legacy file.
- Try a pre-merge build on a merged file and confirm it refuses or, at ceiling 56, record what it does.
- Open the mixed files of 1.7a with the merged build and confirm the refusal names the mix and leaves
  both files unchanged.
- Refuse a file with committed WAL frames and confirm the main file and the log are unchanged.
- Upgrade a pre-merge daemon to the merged build through the update continuity harness on Linux (a
  legacy checkpoint), and through the Windows e2e upgrade with a pre-merge archive and a merged one.
- A pre-merge frontend against a merged daemon, and the merged web against a 28.109 daemon fixture
  (no `overview=list` request).
- Reboot resume against Shut down, auto continue, a kept continue message and an unattended chat.
- The compact overview with a pending prompt and a peer link, and an official shaped parse.
- Command flags with `--model` on a session with its own model, through a switch.
- A pre-merge 1.3 owner adopted, then a new launch with flags refused with a clear message.
- A Windows `shutdown` request leaves no reboot evidence.

## Checked 2026-12-30

An adversarial check by a second author, before any build. What changed and why:

- 1.2: classification runs on its own read-only connection. A read-write connection checkpointed
  committed WAL frames into a refused file when it closed.
- 1.3: a mixed file (official database migrated by a pre-merge fork build) is named in the refusal.
  It used to read as an official database newer than this build.
- 1.4: the empty file and the shape mismatch rows now say matched and refused. Added the mixed rows
  and the second experiment's numbers (21 starts with a row in every table, interruption at every
  commit and inside every transaction, real process kills, commute, refusals).
- 1.7: an official build on a legacy file at 56 runs nothing and leaves a legacy file. Only 53 to 55
  become a mismatch.
- 1.7a (new): a pre-merge fork build on an official database at 53 to 56 mixes it. This is the
  likeliest real loss today, because the owner's everyday database kind is unknown. Added the rule
  that no pre-merge build runs on such a home, and a risk.
- 2.2: two number forms the rewrite pattern missed.
- 2.3: no build from P2 to the end of step 3 is installed anywhere, because a later frontend would
  take its 28.119 for a merged daemon.
- 2.4 and 4.1: upstream's built-in Codex default makes the runtime floor apply to almost every Codex
  launch. Decided that the default goes only to a 1.4 runtime. Upstream's Codex flag list allows
  options the fork's K25 reading says break remote resumes. Those flags now pass through the fork's
  filter and are refused when stored.
- 3: a build left at 0.6.4 is taken for official 0.6.4 by the release ledger, and the Windows e2e
  archive versions change.
- 4.4: the fork files that import upstream's deleted modules, the Windows gate entry upstream deletes,
  and the generated huddle testing bundle.
- 5: the session status bar is a strip of session dots, so the limit shows there as a mark. The
  Artifacts tool keeps its window-local choice and adds no `sidebar_mode` value.
- 6: the Windows client skips bulk forwards before creating a temporary folder.
- 8: risks and adversarial items for the above.

Confirmed as written: the base protocol 28.36, the migration ceilings at each release (52, 53, 54,
56), the conflict counts 1, 15, 38, 38, 42, 65 and 100 at v0.5.12, v0.5.13, v0.6.0, v0.6.2, v0.6.3,
v0.6.4 and the head, the three step lists (23, 27 and 35 new files, none dropped between steps), the
names of every upstream component section 5 uses, the files upstream deleted, the Windows smoke check
mismatch with `BUILD_VERSION`, and that upstream's source build already refuses win32. Not checked: the
reboot resume and Shut down claims beyond reading `RuntimeStore.stopRequested` and the Shut down
attempt, the paced transcript stream, the remaining step conflicts beyond the launch path files, and
anything that needs a build, a browser or a real agent.

## Read by the lead 2026-12-30

The lead read the plan and its check whole before any merge. Added: the kept copy before the bridge
(1.2a), the dated line on renumbered records (2.2) and the readers of documents by path (7). The
preparatory commits P1 and P2 each get their own builder, and step 1 is then the merge alone.

Three facts the bridge rests on, checked by the lead with Git:

- No fork migration file from 053 to 067 was changed, renamed or removed after the commit that added
  it. Every legacy fork database therefore has exactly the shape the pinned SQL makes.
- The original Windows port branch holds a prefix of the base's migrations and none of its own. A
  database it made opens as an official one below 52.
- The history index is a separate file with its own `application_id`. Nothing on either side sets
  that word on the main database today.

Still open, for the owner: which kind of database his everyday home holds. Rule 1.7a stands until he
says which Puddle he runs there.

## Where official did the same job (added by the lead, 2026-12-30)

The owner's instruction of 2026-12-30: official is merged into the fork, never the reverse. The fork
must stay current with official. Official may have built something that does the same job as a fork
feature, possibly better.

Two read-only audits looked for such cases, one starting from each side. They read code and ran
nothing. The lead confirmed four of their claims in Git: `checkDispatch` is a required member of
`SessionCreationCaller` at the official head and the fork has none, `matchesLaunchOwner` exists at
the official head and official's own account migration uses it, and `session-alerts.ts` arrives
with v0.6.2. Every other case below is an audit finding. The step that owns it confirms it in the
code before acting.

### The rule

- Where official does the same job as fork code, the official implementation is the base. Fork code
  keeps only what it adds on top.
- The merged tree never carries two implementations of one job.
- Fork code stays beside official code only where the two do different jobs. The step says why
  under "Decisions taken while merging".
- The rule holds where Git reports no conflict. A fork file that merges cleanly can still be wrong
  against the new official code. After resolving conflicts, each step reads the official changes of
  its range against the fork features they touch.
- Where this section and an earlier section of this plan differ, this section wins. The step
  records the difference under "Deviations".
- Each step reports every case below as one of: adopted official, official as the base with named
  fork extras, both kept as different jobs, or left as a named follow-up.

### Step 1 (v0.5.13)

- Command flags per agent and per account. Official is the base, as section 4.1 says. The fork
  keeps the session's own model and effort, the Codex permission filter and the managed list for
  the fork's extra account kind.
- "Compare accounts" reports command flags that differ between two accounts. A follow-up is
  allowed if it does not fit the step. Record it.
- Two carriers now reach a launch: the session's typed model and effort fields, and raw command
  arguments. Both stay in this batch. Record a follow-up to decide on one carrier.
- Windows: stored flags add to the command line. Check the Windows length budget with flags set.

### Step 2 (v0.6.2)

- Session marks. Official `sessionAlerts` is one list of per-session marks, drawn in the row, in
  both session menus and in the phone list. The fork's limit mark and peer mark become entries in
  that list. This replaces the fork's own drawing in `SessionRow` and overrides section 5 where it
  places the mark by hand on `SessionRow` and `CollapsedSessionDot`.
- The fork's status during a switch (`shownStatus`) is applied where official now presents status:
  the session presentation helper, the status bar, the Attention island and the phone list. A
  switch must not show as needing attention.
- The sidebar session search is official's. The fork's peer caller text is matched through
  official `filterSessionGroups`, not a second filter.
- The redesigned Home and project switcher need a place for the fork's "New chat project" tile, its
  "Claude app chats" tile and chat-kind projects. Place them and take a picture for the lead.
- Window titles: the fork's routes use official `useDocumentTitle`.

### Step 3 (v0.6.4)

- Prompt times. Official `last_prompt_at`, `native_last_prompt_at` and `sessionPromptTime` are the
  base for ordering. The fork's chat project home and its recency queries use them and drop their
  own ordering where it does the same job.
- Messages Puddle sends itself (the kept message on a continue, peer turns, scheduled chats). The
  live value and the value read from the native transcript must agree for the same message. Trace
  both paths. The lead's choice: such a send records a prompt time through official
  `SessionService.recordPrompt`, because the transcript reader will count it anyway. If official
  uses the prompt time for anything where a machine-sent message would be wrong, keep these sends
  out of both paths and record why.
- The chat composer's sends must reach official's prompt record. Confirm that the composer's paste
  and its Enter pass the gateway input path and official `isTerminalSubmission`.
- The fork's own line check in `observeInput` gives way to official `isTerminalSubmission`.
- Storage notice. Official `StorageToast` is adopted. The fork's poll that runs only while the
  window has focus moves into it. The fork's banner changes go.
- Reboot recovery. Official is the base. The fork keeps its Shut down stop requests and the Windows
  boot identity on top, as sections 4.3 and 6 say. Add a test with injected boot identities: a
  session that was at its usage limit when the host restarted is not quietly resumed on the
  exhausted account. It keeps its limit mark and goes through the fork's continue decision.
- Windows and reboot recovery: the boot identity read can take many seconds. Bound it and keep it
  off the path that answers the first request. The stopped-owner branch needs evidence that exists
  on Windows.
- The compact session overview keeps official's columns, as section 4.3 says.
- SSH bulk channel. One audit reports that official already skips it on a Windows client in this
  range. Confirm. If so, keep official's skip and add none of our own. This corrects section 6.
- Worktree change notifications. Test on Windows that a watched worktree folder can still be
  removed. Using the hints for the artifacts index is a follow-up.
- Windows details of this range: an embedded file link must not turn a drive path into a wrong
  path, the media thumbnail spawn and the build version `git` call hide their windows and keep the
  environment they need.

### Step 4 (the head)

- Launch owner check. Official now prepares a runtime before a launch and compares through
  `matchesLaunchOwner`. Every fork launch check compares against the prepared runtime where one
  exists, through the official helper. The fork's own comparisons go. The places the audits name:
  the account switch service, the continue source, and the three peer creation callers. Without
  this change every account switch, continue with a kept message, automatic continue, peer start
  and peer move is refused, and Git shows no conflict.
- Tests for that: each of those five flows passes with a prepared runtime present, and each is
  still refused when the owner really changed.
- `SessionCreationCaller.checkDispatch` is required at the head. The three peer creation callers
  implement it the way official's huddle spawn store does.
- Sign-in checks. Official shares one check per account while it runs, and a comment there rejects
  a cache. Official's sharing is the base. The owner requires instant popups, so the fork's short
  positive answer stays on top only if a count in this step shows an extra probe on the fork's
  flows without it. Record the count either way.
- Native capabilities replace version cutoffs. The fork's version floors for its extra account
  kinds build on official `foregroundProbe`. On Windows the probe runs through the fork's agent
  spawn helper and its account probe counter, so npm shims work.
- Agent panes that open at once with a draft. The chat composer's pending first message uses
  official's draft where the two do the same job. The composer keeps its idle-screen check.
- The Windows smoke check reads the version through official `readBuildVersion`.
- Where the fork carries its own copy of a launch hand-off that official now provides, use
  official's.

### Already standing on official code

No change needed. The account switch extends official `migrateSessionAccount`. The peer hand-over
uses official `buildHandoffPrompt`. Peers use official `askFor` and `SessionCreationCaller` and
share its turn numbering. Usage extends official `usageStats`. Limit detection reuses official
`limitReached`. Shut down reuses official removal and supervision. History reads the official
conversation catalogue.

### Different jobs, both stay

- Peer agents beside programme runs and huddle spawns. A peer outlives a restart and its caller,
  and its caller is an agent holding a narrow grant.
- Chat mode beside Ripple.
- Search over past chats beside the sidebar session search.
- Shut down beside reboot recovery.
- Warm terminals beside SSH terminal continuations.
- Shared agent configuration beside agent command defaults.
- The chat transcript stream beside terminal history pages and pacing.

### Follow-ups, not in this batch

- The Windows CLI's write-ahead log reader checks salts and commit frames but not frame checksums,
  so a torn last commit after a writer crash can read as committed. Every such error is
  conservative (review finding F4).
- A mixed file (an official database a pre-merge fork build migrated) is refused for good with no
  documented repair and no kept copy. Design the hand repair of 1.7a (review finding F6).
- Host removal (`migrate: false`) refuses a legacy file that no open of this release has bridged,
  for example a pre-merge home where this release was installed and never started. Let the removal
  phase take it, or document one start first (review finding F11).
- One launch carrier for model, effort and flags.
- "Compare accounts" does not report command flags that differ between two accounts.
- Windows drive paths in OSC 8 file URLs, which upstream's embedded file links read as POSIX paths.
- The fork's Claude transcript reader against official's smaller readers.
- A last prompt time for the fork's extra account kind that has none.
- The artifacts index on worktree change hints.
- A session at its usage limit across a real Windows restart, including Fast Startup.
- A browser check of a bulk archive where the host refuses one session (step 2).
- Settings opened in about 145 ms at step 2 and 197 to 215 ms at the tip, over the 100 ms bound
  of `perf-popups.mjs`. Settled at step 5: the wallpaper scenes draw after the first frame, one
  per frame, and a closed select builds only its chosen option. See the step 5 note below.
- Translucent panels, upstream's default, drop popup frames to 5 to 14 in 300 ms with 50 ms
  frames in headless software rendering (step 2). Opaque panels give 17 frames of 17 ms. Not
  measured on a real GPU. Settled at step 5 by the lead: the default stays, and
  `perf-popups.mjs` asserts its bounds with translucent panels off under software rendering.
- The chat project home orders its list by `last_activity_at` (`chat/projects/chat-projects.ts`).
  The sidebar and the phone list order by upstream's `sessionPromptTime` since step 3. The chat
  home should follow them (step 3).
- `shutdown.mjs` failed its 115 ms settle bound under translucent panels at step 3. At the tip it
  passes its dialog bounds in either appearance. It takes 302 to 305 s, over the browser runner's
  300 s cap, from screenshots and frame-paced waits, not from the product (step 5).
- 19 of official's 37 `test:preview` checks fail at the tip, each as on the official head. Each
  was broken by a named official commit and is official's to repair (step 6). Until then a browser
  checks only 18 of them in the merged tree.

### Known before the merges

- The browser check `continue-message.mjs` failed because its fixture answered settings with no
  `peerLimits`, which the peer control row reads, so the page went blank. Fixed in the fixture
  (`e9655c0e`), which now starts from the shared settings schema. The product was right.
- `runtime/execution/agent.test.ts` timed out once in the whole Windows daemon gate at the P2
  commit and passed alone three times. Treat one such timeout as a flake and rerun the file alone.

## Decisions taken while merging

2026-12-30, preparatory commit P1 (the fork's own migration track):

- `FORK_CAPABILITIES.json` also carries `version`, the release it belongs to, as
  `DAEMON_RUNTIME_CAPABILITIES.json` does. A file naming another version is never support. It is
  written from the built daemon's passive `--fork-capabilities` flag.
- The comparison rules live in `packages/shared/src/installation/fork-schema.ts`, so the daemon and
  the Windows CLI read a schema the same way. `db/fork/compare.ts` re-exports them and adds the
  build's own pair.
- A schema carries an optional single reading: set for a legacy file and for an official file at 52
  or below, the states a pre-merge build reads by one number. A release without fork metadata admits
  only a state with a single reading. An official file above 52 has none, since a pre-merge fork build
  would mix it.
- A candidate without fork metadata on a database with fork tables is blocked with the existing code
  `candidate_schema_unknown`. Section 1.5 named `database_schema_unknown`, which in the code means the
  daemon could not read its own database.
- A checkpoint without `fork_schema_version` holds the old single counter. The update worker and the
  stopped hand-off recovery check it against the database file, classified read-only: a file with a
  single reading must hold that same number, a file already bridged by a replacement must hold at least
  the pair the bridge maps it to. Restart recovery classifies the file itself. Adoption compares the
  open database's pair with the requirement.
- The restart recovery record gains an optional `database_fork_schema_version`, left out when the file
  was a legacy single-counter file at inspection. Its schema stays strict, so an older reader refuses a
  record that holds it. Downgrade is unsupported (1.7).
- `openDatabase` takes a tests-only `steps` option. Upstream's `migrate()` in `db.ts` calls its hooks
  inside and after each transaction: two lines in a file upstream did not change in range. The tests
  stop after every commit, throw inside every transaction and kill a child process through them.
- The kept copy is written as `<copy name>.partial`. A leftover partial file is removed at the next
  open. Anything else at that path refuses the open.
- No protocol number changes. `FORK_CAPABILITIES.json` is passive release metadata, and the
  checkpoint and restart records are private files. A bump would also break the renumbering of P2.
- The Windows CLI reads a single counter of 53 to 67 as a legacy fork file. No official database can
  exist on a Windows host, since only the fork runs there. Changed on 2027-01-01 (review finding F1):
  an official home copied or restored onto a Windows host can, so a single counter of 53 up to
  `UPSTREAM_SCHEMA_CEILING` (56) is read as possibly either. It refuses a candidate without fork
  metadata, and a pair candidate must fit both readings. Its reader keeps the name
  `readSqliteUserVersion` while it now reads both header words.
- Tests that run only on POSIX (startup, restart recovery, the update worker) ran on the Linux clone.
  The Windows gate gains the eight files under `test/db/fork/`.

2026-12-30, preparatory commit P2 (fork minors above upstream's):

- The gap rule lives in `packages/shared/src/fork/application-gap.ts`. `protocol.ts` gains one import
  line, one call inside `supportsApplicationFeature` and a two-line note before the 28.47 entry.
- This plan is left out of the pass. It holds the mapping and upstream's own 37 to 46, so its old
  numbers stay as the sections above were written.
- Numbers that the two branches carried before their join on 2026-12-08 stay as written: the Windows
  entries' 28.37 to 28.41 on `windows-native` and the lean list's 28.58 on `chat-mode`, in
  `docs/acceptance/integration.md`, `docs/acceptance/windows-native.md`, `docs/roadmap/shutdown.md`,
  `docs/roadmap/windows-native.md` and `packages/shared/PROTOCOL.md`. They never meant a feature on
  this branch. The dated line of those four documents says so.
- The dated line goes into the records under `docs/acceptance/` and `docs/roadmap/` only.
  `docs/huddle.md`, `docs/puddlang.md` and `docs/windows.md` describe the current tree, so their
  numbers moved without a line. `docs/reports/` held no number in range.
- Section 2.2 listed two forms beyond `28.n` and `major: 28, minor: n`. The pass found five more, each
  a peer version in a test or fixture: `{ minor: 56 }` in two shutdown fixtures, the `v(n)` helper of
  `web/test/peers/peer-view.test.ts`, `protocol.minor >= n` in the migration preflight fixture,
  `PROTOCOL_VERSION.minor` asserted against a literal in five shared tests, and
  `major: PROTOCOL_VERSION.major, minor: n` once. Each moved by ten, so each still stands where it
  stood among the fork floors.
- The arbitrary `minor: 40` of the POSIX invariance fixture moved to 50 for the same reason. No POSIX
  command changed.
- The floor test compares each floor with a copy of the table and each protocol comment line with a
  phrase of its feature. A floor from 37 to 46 passes only once `protocol.ts` holds upstream's entry for
  it, so step 1 needs no edit to the test.

2026-12-30, step 1 (v0.5.13, 229c2813):

- Two optional adapter hooks carry the provider rules, beside upstream's `managedOptions`:
  `withoutLaunchOptionArgs(args, { model, effort })` and `commandFlagIssue(args)`. Each lives in the
  agent's own folder. The option parsing they share is `agents/command-options.ts`, which reads
  `--name value`, `--name=value`, `-x value`, `-xvalue` and `-x=value` and keeps everything after
  `--`.
- `sessions/command-flags.ts` resolves a launch's arguments for one account: the profile default,
  then the account's own flags, each scope stripped of the model or effort options the session sets.
  Create, resume and the switch all call it with the account the launch runs on.
- The built-in Codex default is marked by a count, `builtinCommandArgs`, a daemon-only field of
  `LaunchOpts` and of the launcher's options. It is the length of the default when the profile stores
  no Codex default row (`AccountStore.storesCommandDefault`), else 0. `runtime/lifecycle/command-flags.ts`
  drops `command_args` for a runtime below 1.4 when every argument is built-in, and refuses with 409
  `command_flags_unsupported` when any stored argument is present.
- Codex refuses on save any stored option that `withoutRemotePermissionArgs` would remove, compared by
  length. The fork viewer replays the flags kept after that filter, so its prefix length counts those.
- Antigravity's managed list: `--dangerously-skip-permissions`, `--mode`, `--conversation`, `-i`,
  `-p`, `--output-format`, `--json-schema` and `--disable-slash-commands`. Its flags lead the
  launch, resume and headless arguments, as upstream's do for the other agents.
- The profiles route calls `commandFlagIssue` after upstream's shared validation, for both scopes,
  and answers 400 `invalid_request` with the adapter's sentence. The web dialog shows it on Save.
- Windows: a new chat counts the command flags inside the 24,000-character budget, with the
  onboarding notes (`assertWindowsPromptFits`). Resume and the switch already check the whole command
  line in the Windows resume plan, so they needed no change.
- The settings dialog joins the account row: the flags button sits in the row's control group before
  Login, beside the peer fields. Its feature check reads the section's existing version query.
- `agent-launch.test.ts` keeps the fork's Windows skip and gains upstream's flag assertions.
- `test/db/fork/read-only.test.ts` built its legacy 67 file from a merged file at the upstream
  ceiling. With 053 in the tree that file holds `accounts.command_flags` and reads as mixed, so the
  fixture now builds the merged file at 52. `helpers/db/fork.ts` gains the starts of an earlier
  merged build, (52, 1) to (52, 15). `interruptions.test.ts` gives its two loops 180 seconds.
- Upstream's embedded file links take POSIX paths only. A Windows drive path in an OSC 8 URL is not
  read as a Windows path. Named follow-up below.

2026-12-30, repair after step 1 (two browser checks):

- Upstream's release note at first load stays as upstream wrote it. It only shifted the timing of
  a fork fault: the chat's reading surface read the browser's clamp of the scroll, after a late
  diagram shrank the content, as the reader scrolling, and dropped a reveal's line. The fix is in
  the fork's `chat/reading-place.ts` (`adac37d0`). No upstream file changed.

2026-12-30, step 2 (v0.6.2, 9f9d74e7):

- Session marks: upstream's `sessionAlerts(session, context?)` gains one optional argument and two
  entries from the fork's `workspace/sessions/fork-alerts.tsx`: the peer link first and the usage
  limit after the skipped permissions mark. The row passes `canMigrate` and the peer text. The
  session menus and the phone list pass nothing, so they show the limit with its short text and no
  peer mark. The icons keep `role="img"` and the `data-session-limit` and `data-session-peer`
  attributes the browser checks read.
- Peer caller text: upstream's `filterSessionGroups` gains an optional fifth argument,
  `extraText(session)`, added to the text it matches. The sidebar passes the caller's title. The
  phone list passes nothing.
- `shownStatus` is applied in upstream's new `session-presentation.ts` (the Attention group),
  `SessionSelectionToggle.tsx`, `PhoneSessions.tsx` (the archive glyph) and the collapsed rail's
  status dot, which the status bar draws.
- Artifacts on the tool rail: `ToolCanvas` takes `artifactsOffered`, and the fork's
  `artifacts/canvas-tool.ts` appends the Artifacts tool last. The tool type is the fork's
  `NavigatorMode`, and selecting goes through `navigatorPatch`, so `sidebar_mode` never holds
  `artifacts`.
- Home: "New chat project" and "Claude app chats" are buttons in upstream's `ShellControls home`
  group after Open project, not tiles. Upstream moved its own Open project tile there.
- The waiting count in the window title is gone, as upstream removed it. The fork's
  `followWaiting` still decides the notification.
- The create dialogue keeps upstream's meaning of an open with no target: the current project. The
  fork's `CreateSessionHost` takes the kind, the target and the account.
- `ProjectMenuBody` takes the fork's `kind` and `accounts` from upstream's two new callers too:
  `ProjectSwitcher` reads the accounts query only inside a project, and `SessionStatusBar` builds
  the list from its account labels only when it shows a project label.
- `LocalPhonePane.tsx` keeps the fork's `phoneShowsReconnecting` with upstream's surface classes.
  `PhoneTerminalBar.tsx` is upstream's file. The fork's only change there was `shownStatus` in the
  session list, which upstream moved into `PhoneSessions.tsx`, where it now sits.
- The fork's past-chat routes title the window through `useDocumentTitle('page', …)`: "Claude app
  chats", an archived chat's title, and "Conversation".
- The appearance section keeps upstream's rows and adds the fork's "Claude Code sessions open in"
  after them. `client-settings.ts` runs upstream's appearance normalisation, then the fork's
  `agentSessionView` check.
- Upstream removed the `island-outline` utility: every surface is borderless and told apart by fill
  and spacing. The fork's islands that used it (the parity account island, the chat banners and the
  prompt card) keep their fill and lose the outline. The parity check now asserts no outline, and
  SPEC says so. Upstream's dialogues are known by `bg-surface`, so the fork's content fade in
  `overlay-motion.css` matches that fill as well as the old outline.
- The 15 px default type made `size-9` 33.75 px. The chat's Attach, Send and Stop take `size-10` on a
  coarse pointer, so they stay at least 36 px.
- Upstream wrapped a pane tab's title in `.pane-tab-label`. The fork's rule that reserves room for
  the Chat and Terminal toggle now names that element, so the hover tray sits beside the toggle.
- On one project the project's menu is the top bar's switcher, as upstream draws it. The memory
  dialogue returns focus to the sessions list's project header when one is shown, else to the
  switcher.

2026-12-31, step 3 (v0.6.4, b3db9b4a):

- The list overview (28.43) keeps upstream's columns and cells exactly. A fork client adds
  `fork_columns=1`, and each row then carries a separate fork list beside upstream's cells:
  `agent_session_ref`, `agent_model`, `agent_effort`, `peer_control`, `peer`, `limit_reached_at`,
  `pending_prompt` and `account_switching` (`shared/fork/session-overview.ts`). The web always asks
  for it over SSH and merges it back into each row. No view falls back to a request per session.
  This is application 28.120.
- A peer at 28.119 is a build of the first merge, which holds upstream only up to 28.37. The gap
  rule refuses it 28.38 to 28.46 (`fork/application-gap.ts`, `firstMerge`).
- The host boot read starts beside the database open, not after the boot pass. The daemon still
  waits for it before the reconciler and before it listens, because the reconciler needs the boot
  id. On Windows each of its two registry queries is bounded at 30 seconds and they run in
  parallel. Measured on Windows 11, the read took 44 to 50 ms in three runs.
- Messages Puddle sends itself record a prompt time through upstream's
  `SessionService.recordPrompt`: a kept continue message, a switch's prompt and a dispatched peer
  turn, for the child's session (`PeerAsks.onSent`). A restart note is not recorded, as upstream's
  restart records none. The fork has no scheduled chats yet, so none record one.
- Upstream's prompt time sees a terminal submission only. The composer's paste and Enter reach it
  through the gateway's input path, so the chat needs no change there. The fork's `observeInput`
  stays for its own job: the unattended mark, the peer takeover and the capture burst on any line
  end.
- Over SSH, chat transcript pages and the move review's preflight read share the `sessions` class
  with the session lists (`web/lib/transport/fork-read-priority.ts`). Before, they waited behind
  sidebar reads. Session, switch and peer events arrive on the WebSocket, which upstream does not
  pace. Chat sends go through terminal input. Attachments use upstream's upload, which it treats as
  bulk. That is upstream's intent and stays.
- Upstream's SSH bulk channel is not opened on a Windows client (`cli/lib/connection/connect.ts`).
  No skip of our own was added.
- The storage toast keeps the fork's poll that runs only while the window has focus, every 30
  seconds.
- `test/runtime/restart/database.test.ts` drops upstream's 056 index and its 054 to 056 columns
  before it rewrites a file to the legacy fork number 67, as a pre-merge fork file has none.
- The build version `git` call named in section "Step 3 (v0.6.4)" is not in this range. It arrives
  with step 4.

2026-12-31, step 4 (the head, a2413fbd):

- Launch memory admission is official's `admitRuntimeLaunchMemory`. The fork's wait
  (`contention.ts`) runs inside it with official's bound and step. It also waits out a rollback
  journal another writer is removing, and it refuses at once when the launcher closes. A launch
  whose own grant is already recorded is refused, never overwritten.
- `SessionService.create` keeps the fork's order: the fork's launch preflight runs first, then
  official's shared sign-in check. The fork's kept sign-in answers (`LoginAnswers`) stay the
  production path, and official's one shared check per account is the fallback when no kept
  answer exists. Counted on the switch, continue and peer start flows of this tree, the kept
  answer makes one probe where the shared check alone made three.
- Official removed the Claude Code and Gemini CLI version cutoffs and `checkLifecycleSupport`. They
  stay removed. The fork keeps Claude Code's prompt hook gate (2.1.300) and Gemini CLI's 0.73.0
  folder trust check, since each guards a behaviour change the fork verified, not a test release.
- Official deleted `lifecycle-version.ts` and `version-cache.ts`. The fork's version reads that
  still need a number (the agent view variable, the Gemini trust floor and the account kinds) live
  in `agents/cli-version.ts` and `cli-version-cache.ts`, built on official's `foregroundProbe`.
- `foregroundProbe` runs through the fork's `execAgent`, so a Windows npm shim starts hidden. Its
  bound is 10 seconds on Windows and official's 3 seconds elsewhere.
- Codex chooses `--no-daemon` from its help text, as official does. The fork's K25 permission rules
  stay on top of that choice.
- A new agent pane's draft has one owner. In chat view the chat composer takes it
  (`chat/composer/launch-draft.ts`), and the terminal's insert bar does not offer it. The composer
  keeps its pending record and idle-screen check.
- The web transport's readiness check is official's `inputReady`. The fork's `isReady` callers use
  it, so one check decides both the insert bar and the chat's sends.
- `fetchRepo` takes official's open throttle and fetch coalescing. A fetch the user starts runs
  with prompts on and never joins an unattended fetch, so Git Credential Manager can still ask
  for a sign-in. An unattended fetch joins any running fetch.
- The huddle testing kit's portable file limit is 512 KiB, up from official's 256 KiB. The fork's
  shared package makes its testing chunk 280,741 bytes, and the limit only guards against a
  runaway bundle.
- The peer creation caller implements official's `checkDispatch`: it reruns the authority check
  and requires the exact runtime it bound (runtime id, incarnation and launch id) for the chat it
  recorded, with the peer link unchanged.
- The Windows smoke check reads the tree's `BUILD_VERSION` through official `readBuildVersion`,
  as `install.sh` does, and falls back to the release version. The build label's `git` calls pass
  `windowsHide`.
- A launch binds its conversation at the session start hook, as official does, and reaches full
  synchronisation there, not at preparation. Keys the owner typed before that hook keep the draft
  guard through the first bind (peer agents X50). A switch or an end still clears it.
- Documents follow section 7. Each fork addition to an official topic file was moved to a fork
  file when it was a whole added line or paragraph. A fork change inside an official line stays in
  that line, as the smallest seam. Added code blocks in official files stay where they are.

2026-12-31, step 5 (popup timing, wallpaper ink and the shutdown check):

- Settings mounted in 186 to 215 ms on Appearance. Upstream's wallpaper picker drew every scene as
  a live SVG on the first frame: 1,624 of the dialogue's 1,993 elements. Each scene now draws
  after the first frame, one per animation frame, in a tile that already holds its room. The
  queue lives in `lib/hooks/fork-after-first-frame.ts`. `BackgroundSettings.tsx` changes by one
  wrapper, an import and two utility classes. Medians of three runs of `perf-popups.mjs`: Settings
  91 and 104, 89 and 109, 92 and 106 ms for mount and settle, with 17 or 18 frames and a worst
  frame of 17 ms. The last scene is in 930 to 1,032 ms after the click.
- A closed select builds only its chosen option until after the first frame or until it opens
  (`components/ui/fork-select-first-frame.tsx`). `select.tsx` changes by an import, the root and
  one line in `SelectContent`. Without it Settings mounted in about 131 ms with the scenes
  deferred.
- The patterns block lies below the dialogue's fold, so it uses `content-visibility: auto` with
  its own height, 37.9rem (606.4 px), as the fallback. The height is the same at 800, 1024, 1440
  and 1920 px wide, so the scroll height does not change when it draws. Without it the mount
  medians were 95, 99, 101 and 104 ms, two of four runs over 100 ms. With it they were 89 to 94
  in five runs.
- The lead's decision on translucent panels: the default stays, and no fork switch turns the blur
  off. Under software rendering `perf-popups.mjs` asserts its bounds with `translucentPanels` off
  and prints the default appearance without asserting it. Under hardware rendering it asserts the
  default. The default appearance in software rendering: Settings 89 to 95 ms mount, 138 to 141
  settle, 5 or 6 frames, worst frame 50 ms.
- Fork overlays draw no backdrop filter of their own. The audit found two, the chat's "Latest"
  button and reveal line (`ChatReader.tsx`), now on their 85 per cent fill. Every other blur in
  the web package is official's. The effect on frame times was not measured.
- `useWallpaperInk` costs nothing at idle: 0 callbacks in 30 s. A terminal burst under the DOM
  renderer cost 0.94 to 1.06 ms per second and a streaming chat reply 0.84 to 1.38, about 33 and
  20 observer callbacks per second. Mutations inside a terminal, a chat or an editor now start no
  scan (`host/background/fork-ink-mutations.ts`, one line in `chrome-contrast.ts`). The same burst
  costs 0.56 to 0.70 ms per second and the chat 0.41 to 0.47. With 10,000 extra elements on the
  page: 0.66 to 0.70 and 0.28 to 0.31.
- `shutdown.mjs` took 302 to 305 s at the tip and 291 to 292 s at `854100fa`. Each case is 0.2 to
  0.6 s slower, the dialog timings are unchanged and the preview loads 50 ms sooner. Its 50
  screenshots take 6.0 s against 2.8 s, and frame-paced waits under translucent panels add about
  9 s (295.7 s with them off). Nothing a person waits for got slower, so the product is unchanged.
  The check passes in 303 to 304 s without the runner's 300 s cap. No bound was raised.

## Deviations

2026-12-30, preparatory commit P1:

- No upstream migration beyond 052 is in the tree yet, so a fresh database ends at (52, 15), not the
  (56, 15) of the tables above. Those rows hold once step 1 brings 053 to 056. The tests take every
  starting point from the lists, so they grow without edits.
- Section 1.2 named three seam lines. `db.ts` has five: the read-only inspection, the unchanged-counter
  recheck on the read-write connection, the legacy exception in upstream's ceiling check, the bridge and
  the fork track.
- Section 1.6 showed `FORK_CAPABILITIES.json` without `version` (see above).
- `index.ts` prints `HOST_CAPABILITIES.json` through `buildHostCapabilities`, which calls
  `hostReleaseCapabilities` with `max(DATABASE_SCHEMA_VERSION, 67)`.
- The read-write connection rechecks both counters before upstream's check. Another process that
  wrote the file between the two connections makes it refuse, and closing that connection may still
  checkpoint the other writer's frames. The window is the time between two opens.

2026-12-30, step 1 (v0.5.13, 229c2813):

- The merge had 14 conflicts, not 15. `db/migrations/index.ts` merged cleanly, as P1 meant.
- The plan's tables expected 053 to 056 in step 1. v0.5.13 brings only 053, so a fresh database ends
  at (53, 15).
- Section 4.1 asked that the dialog say a refused Codex option before saving. Upstream's dialog runs
  only the shared validation, so the refusal comes from the route when the owner presses Save.
- Section 4.1 named a test of a remote Codex 0.154 resume with `--add-dir /x` stored. No real Codex
  runs in this batch. The tests cover the filter on the stored flags, the viewer's replay prefix and
  the refusal on save.

2026-12-30, step 2 (v0.6.2, 9f9d74e7):

- The merge had 24 conflicted files: the 23 section 4.2 names and `CLAUDE.md`.
- Section 5 drew the limit mark by hand on `SessionRow` and `CollapsedSessionDot`. The lead's step 2
  note overrides that: the mark is an entry of `sessionAlerts`. `CollapsedSessionDot` draws no
  alerts in upstream's code, so the collapsed rail and the status bar show no limit mark. They
  show the shown status only.
- Section 4.2 asked for a test that a bulk archive of a session with `account_switching` set is
  refused for that session only. The daemon has no such refusal: archive stops the session through
  the lifecycle mutex the switch holds, so it waits. Upstream's bulk archive sends one request per
  session and settles each alone (`Promise.allSettled`). The web tests have no React renderer to
  drive the hook. A browser check of a bulk archive with one refused session is a named follow-up.
- `HUMANS.md` is upstream's file byte for byte. The fork never changed it.

2026-12-31, step 3 (v0.6.4, b3db9b4a):

- The merge had 37 conflicted files, not 27. The other ten are `SPEC.md`, `sessions/service.ts`,
  `shared/protocol.ts`, `shared/test/api.test.ts` and six web files that step 2 touched:
  `PhoneSessions.tsx`, `ShellLayout.tsx`, `Terminal.tsx`, `SessionList.tsx`, `SessionRow.tsx` and
  `session-presentation.ts`.
- Section 4.3 said a reboot resume sends a kept continue message once. It does not. The boot pass
  calls `SessionService.resume` with no continue flag, and that clears a kept message, as a boot
  auto-resume does. The session comes back once, on the account it was on, with the unattended
  environment in place. A test pins this (`sessions/reboot-resume.test.ts`). Reversed by the
  account switching roadmap, section 13 (K26.3): the boot pass will send the kept message once.
- Section 4.3 asked for a test with a due second decision. A reboot-marked runtime is interrupted,
  and the continue decision only takes runtimes that are prepared, running or exited. So a usage
  limit on that runtime is not taken, and the boot pass resumes it once on its own account. A
  decision held from before is withdrawn by the resume, which is not a passive event. The test
  checks both, with the limit's pending list empty before and after. Reversed by the account
  switching roadmap, section 13 (K26.9, K26.10): a held session is skipped at boot and its decision
  acts at the reset, and a lost owner's limit is decided at boot.
- Section "Step 3 (v0.6.4)" asked that a session at its usage limit keeps its mark and goes through
  the continue decision after a restart. It keeps its mark. It does not go through the decision,
  for the reason above. The owner continues it by hand, as after any resume. Reversed by the same
  section (K26.10).
- Section 4.3 asked for a test that a transcript change reaches a paced SSH viewer while bulk
  traffic is queued. Upstream's daemon pacing governs terminal output only, and the transcript
  stream does not pass through it. The fix above moved the chat's page reads into the `sessions`
  class, and a unit test pins the classes. No test drives a real SSH link.
- A switch now sends one more `sessions-changed`, from the prompt time of the switch's prompt.
  `sessions/switching-state.test.ts` expects it.
- `peers/acceptance-gates.test.ts` requires every peer test file to be named in the peer
  acceptance coverage, so `docs/acceptance/peer-agents.md` names the new prompt time test.
- 2026-12-31, step 6. Steps 2 to 4 counted 19 to 21 of official's browser checks as failing on
  a pure tree. At the official head the right count is 20 of 37, and each is broken by a named
  official commit. Official's checks also expect macOS: screenshots under `/private/tmp`, no
  system fonts named like the bundled ones, and Playwright's own Chrome build. A runner copy,
  `int-browser-official.sh`, closes those gaps, and with it no failure comes from the runner.
  `huddle/canvas/large-graph.browser.mjs` is not in official's list. `explorer-actions.mjs`
  fails on the official head and passes here only because the fork's fixture has a router. Of
  step 2's ten "Files row" checks, eight still wait for a Files row, which `18fdcd39` stopped
  showing at load. `appearance-motion.mjs` waits for a Navigators button the same commit removed.
  Official repaired `file-editor-settings.mjs` in `110737cf`.
- 2026-12-31, fix-up after the check. Section 3 asked that every build leaving the worktree, the
  Windows e2e archives included, take 0.6.1000 or later. A launch of a 0.6.1000 archive from this
  tree's CLI is refused: the CLI pins 0.6.4 and the installer refuses an archive of another
  release, on POSIX as on Windows. Section 3 now keeps the first archive and the CLI at 0.6.4 and
  names only host archives installed by `puddle upgrade daemon --tarball` 0.6.1000 and later.
