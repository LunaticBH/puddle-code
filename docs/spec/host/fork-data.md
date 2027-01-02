# Data model additions (fork)

Fork additions to the [specification](../../../SPEC.md). Each part names the SPEC section it extends. Upstream's topic files hold the base contract.

## 3. Data model (SQLite)

Extends SPEC §3.

After `created_at TEXT NOT NULL,`:

```sql
  peer_access TEXT NOT NULL DEFAULT 'full',  -- full | call_only | start_only | off (fork migration F10, peer agents X7, §11)
  peer_note TEXT,                       -- owner's note for peers, 1 to 280 characters, null for none (fork migration F10)
```

After `abbrev TEXT,                          -- ≤5-char uppercase rail label `:

```sql
  kind TEXT NOT NULL DEFAULT 'code',    -- 'code' or 'chat' (fork migration F04, §11 Chat projects)
```

After `cwd TEXT,                             -- terminal-only, worktree-relat`:

```sql
  continue_pending TEXT,                -- a failed switch's continue message for the next Resume (fork migration F05, §5), never on the wire
  unattended INTEGER NOT NULL DEFAULT 0, -- 1 while nobody has taken over a chat a huddle spawned (fork migration F07, §4), never on the wire
  peer_control INTEGER,                 -- the chat's peer switch: null follows the profile's peerControl, 0 off, 1 on, follows the runtime through a native switch (fork migration F10, §11)
  continue_switch TEXT,                 -- a switch in flight, bounded JSON of at most 512 bytes (fork migration F16, account switching K26.4, §5), never on the wire
```

After `);`:

```sql
CREATE TABLE auto_continue_redecisions ( -- automatic continue's second decision at a reset (fork migration F06, §5), never on the wire
  runtime_id TEXT NOT NULL,              -- with limit_id, the owner's limit: one row per limit
  limit_id TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  account_id INTEGER NOT NULL,           -- the account the limit was on
  segment_id TEXT NOT NULL,
  conversation_id INTEGER,               -- the exact native conversation decided for
  agent_session_ref TEXT,
  agent_model TEXT,                      -- the stored model at the first decision, null for none
  limit_model TEXT,                      -- the model the limit's text named (K19), null for none
  event_mark INTEGER NOT NULL,           -- the newest session event then: a later one of the owner's cancels
  reset_at TEXT NOT NULL,                -- the earliest known reset of the accounts that held it
  due_at TEXT NOT NULL,                  -- reset_at plus one minute
  stored_at TEXT NOT NULL,
  state TEXT NOT NULL,                   -- pending|consumed|cancelled|refused, back to pending only for an act a closing daemon cut off before it did anything (K26.30)
  action TEXT,                           -- source|switch, once consumed
  reason TEXT,                           -- why it was cancelled or refused
  settled_at TEXT,
  PRIMARY KEY (runtime_id, limit_id)
);

CREATE TABLE peer_links (                -- who started or continued a chat (fork migration F09, peer agents X8), never on the wire yet
  session_id TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
  profile_id TEXT NOT NULL,
  caller_session_id TEXT,                -- the chat that started it, null only for a continuation of a root
  root_session_id TEXT NOT NULL,         -- the tree's root: never the row's own chat, never changed
  depth INTEGER NOT NULL,                -- 0 exactly when there is no caller
  kind TEXT NOT NULL,                    -- child|move|adopted
  pattern TEXT NOT NULL,                 -- consult|delegate|review|move|adopted
  access TEXT NOT NULL,                  -- read|write, a request the child is told
  lifetime TEXT NOT NULL,                -- caller|independent|one_shot
  request_id TEXT,                       -- unique per caller with caller_session_id, null on a move
  intent_digest TEXT,                    -- 64 hex, the request body's digest
  created_at TEXT NOT NULL,
  stop_requested_at TEXT,                -- X14: the first peer stop's time. Takeover and report come later
  stop_attempted INTEGER NOT NULL DEFAULT 0,  -- X14: 1 once a peer stop was decided, before its send
  owner_took_over_at TEXT,
  report TEXT,
  report_at TEXT,
  UNIQUE (caller_session_id, request_id)
);

CREATE TABLE peer_moves (                -- a move a chat scheduled for itself (fork migration F15, peer agents X16)
  id TEXT PRIMARY KEY,
  profile_id TEXT NOT NULL,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,  -- the moved chat
  caller_session_id TEXT NOT NULL,       -- the chat that asked: the moved chat itself before X32
  request_id TEXT NOT NULL,              -- unique per caller
  intent_digest TEXT NOT NULL,           -- 64 hex, the body's digest without its request id
  root_session_id TEXT NOT NULL,         -- the moved chat's root when it was scheduled
  kind TEXT NOT NULL,                    -- continue|hand_over
  target_account_id INTEGER NOT NULL,
  model TEXT, effort TEXT,               -- the checked choice, null for the agent's default
  note TEXT NOT NULL,                    -- normalised, at most 16 KiB
  take_children INTEGER NOT NULL DEFAULT 0, stop_source INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL,                  -- pending|running|stopping_source|done|failed|dropped|cancelled
  new_session_id TEXT,                   -- the hand-over chat
  briefing_ask_id TEXT,                  -- its first exact ask
  error_code TEXT,                       -- a refusal code, or why a continue was dropped
  created_at TEXT NOT NULL, settled_at TEXT
);                                       -- UNIQUE (caller_session_id, request_id), one pending row per session_id

CREATE TABLE runtime_launch_origins (    -- a launch or resume asked through a remote lease (fork migration F11, peer agents X10)
  runtime_id TEXT PRIMARY KEY REFERENCES runtime_bindings(runtime_id) ON DELETE CASCADE,
  origin TEXT NOT NULL CHECK (origin = 'remote'),
  recorded_at TEXT NOT NULL
);
```

`runtime_launch_origins` holds one row for each runtime whose launch or resume was asked through a remote lease. The create and Resume routes name the origin from the lease, and the session service and launcher carry it to `RuntimeStore.prepare`, which writes the row in the same transaction as the binding. A local create or Resume writes no row. A launch nobody asked for, such as auto-resume, a migration or a restart, keeps the origin of the newest earlier runtime of the same placement. So a remotely launched chat gets a `caller` peer grant again only after a local create or Resume (roadmap 3.3 rule 9). The row is never in the launch record, the launch fingerprint or the binding row.

`peer_links` holds the provenance of chats another chat started (peer agents, X8). A chat with no row is its own root at depth 0. A child takes its caller's depth plus one and its caller's root. A continuation (`move`) takes its source's caller, depth and root, so a move never makes a new root. A move row keeps no request id, because its inherited caller did not send the move: the requester and request id of a move live in `peer_moves` (X16), so a move's id never meets a start of that caller or a sibling's move. Child and move rows are written only through the peer session creation caller (`peers/creation-caller.ts`), inside the session insert transaction, so a child never exists without it and a refused row leaves no session. Adopted rows (X31) are written by the adopt route for a chat that already exists. A trigger refuses any update of a row's session, profile, root, depth, kind or time. Its one foreign key is its own session, so it goes only with that session row (account or profile removal of archived chats). No run, spawn or runtime table refers to it, so nothing a run does removes it. The daily start and move counts of a tree are `COUNT(*)` reads on `(root_session_id, created_at)` over the 24 hours before the request, so they survive a restart. Indexes: `caller_session_id`, `(root_session_id, created_at)` and `profile_id`. Start (`POST /agent-peer/chats`, peer agents X12, §6) writes child rows. A hand-over move (`POST /agent-peer/move`, X16) writes move rows. A continue keeps its placement and writes none, so the tree's daily start and move counts also count each continue row of `peer_moves` that was not cancelled or dropped. A session carries its row as the optional `peer` object (fork 108): `caller_session_id` (null for the owner's own chat handed over), `root_session_id`, `depth`, `pattern`, `access` (a request, not enforced), `lifetime` and `owner_took_over`, absent for a chat with no row.

**Owner takeover (peer agents X17, D21).** `owner_took_over_at` is set once, by `peers/takeover.ts`, when the owner takes over a chat another chat started: his first free key to its agent terminal or his Resume. A key is what `peers/owner-keys.ts` (`ownerKeyed`) counts: terminal replies, focus reports, pointer reports of any kind (motion, press, release, wheel) and bare or modified cursor keys do not count, nor does input to an extra shell, so scrolling or clicking to watch a chat takes nothing over. The unattended mark still ends on the wider `ownerTyped`. In one tick, with no await, the row is written, the chat's grant is revoked (grant rule 7 then refuses a new one), and its open ask settles `owner_took_over` in Puddle only, with nothing written to the chat. Its caller's later asks answer 409 `owner_took_over`. An answer is not a takeover: typing while the chat probably waits on its owner during a peer ask (an open prompt, or the idle status while its turn has not ended), and every `prompt/answer` choice, keep the caller in control and the grant. A start-up or trust dialogue before the first ask is sent is not such a wait, so typing there takes the chat over. A key in the gap after a turn ends but before its result is stored reads as an answer, and the next key after the result takes the chat over. The open ask keeps the wait (`owner_waited`), so the human input that may end its turn settles it `owner_answered`. A Resume is never an answer. Hand back (`POST /api/sessions/:id/peer/hand-back`, §6) clears the column and rotates the grant. It never clears the control's draft guard, since a draft may still sit in the composer: that guard clears on a quiet empty composer (X52) or when a native turn starts. Events `peer_taken_over` ({by: input or resume}) and `peer_returned` are written on the chat with `caller_id` and on the caller with `chat_id`, ids only. A Codex turn that ends on "Human or native input interrupted the automated turn" is not a takeover: it settles `failed` with reason `input_interrupted`, since the takeover logic matches only the shared `TURN_ERRORS.humanInput`. The runtime owner ends an ask with that error only for a message that holds a key or a paste (X50, in the runtime owner's terminal input), so opening or focusing a child's terminal view, which sends a focus report, ends no ask. A bare cursor key still ends the turn as human input in the runtime owner, since it can recall history into the composer, while `ownerKeyed` does not count it toward the takeover mark. So the ask service settles human input as `owner_took_over` only when the chat's takeover mark is set (X50 review). With no mark and no wait it settles `interrupted` with reason `input_interrupted`, and the grant keeps admitting the caller's asks.

**Moves (peer agents X16, roadmap 3.16).** `peer_moves` holds each move a chat scheduled for itself through `POST /agent-peer/move` (§6), written by `peers/move.ts`. A move to an account of the same agent whose sessions migrate (`capabilities.migratableSessions`, today Claude Code) is a `continue`. Every other move, same agent included, is a `hand_over`. At most one move of a chat is unsettled: another refuses `move_pending` while one is pending, running or waiting to stop its source. It runs once, when the session service reports the chat `waiting_input` after scheduling, never at scheduling and with no polling: one update moves the row from `pending` to `running`, so it never runs twice. A chat that reads `exited`, `interrupted` or `archived` instead (an owner stop, a kill, a failed spawn, an interruption or archive) cancels its pending move with `source_stopped` or `source_archived` and never runs it, so a move never resumes or replaces a chat its owner stopped. A daemon that stopped during a run marks the row `failed` with `interrupted` at boot and never runs it again. A failure is recorded with its code and never retried. A continue reads the migration preflight first and is `dropped` with its reason when anything would be interrupted (`preflightInterrupts`). It then calls `SessionService.migrate` with the reviewed fingerprint, `refuseInterruption`, no trust carry, skip from the target account (X5), the model and effort the move names with the chat's stored ones for whatever it does not name, read when the switch begins (X51). A named model with no named effort keeps the stored effort only when the target agent's catalogue lists it for that model (`effortsFor`), else it runs on its default effort (`keptLaunchChoice`, X51 review). The note goes in as the switch's `prompt`, the resumed chat's first message and the only one, since no continue message is added. The message (`peers/move-note.ts`) is one fixed sentence starting `[Puddle]` that names the source and target accounts by label (without quotes, `%` or `!`) and says the note it left follows, then the note on its own lines. A Windows host refuses a line break in that message, so there it is one line and each run of line breaks in the note becomes one space. It never starts with `-`. One delivery: the launch carries the note, or the switch fails as a whole and the move is recorded `failed`, never retried. With the note as its launch prompt the chat reads `running` until its turn ends. When the move is asked for, the model and effort the chat will run with on the same agent are checked as agent-settings checks a choice, and a continue's message is checked with `continuePromptRefusal`, against the Windows prompt budget (413 `prompt_too_large`) and, on Windows, against what the agent's own launch cannot carry (400 `invalid_request`, the switch's cmd.exe check), so such a move is refused with nothing recorded. The switch checks all of them again before anything stops. It always stops the source process, since it is the same chat, and refuses `stop_source`. A hand over creates a new chat through managed creation in the source's worktree with the source's title and mode, the move's model and effort (on an account of the same agent the source's stored ones for whatever the move does not name by the same `keptLaunchChoice` rule, on another agent that account's default), `unattended`, skip from the target account (`targetAccountSkip`) and the peer creation caller of kind `move`, whose `peer_links` row, the move's `new_session_id` and, with `take_children`, one update passing the source's children to the new chat commit in the session insert transaction. The launch takes the same launch-note rule as start (`peers/launch-note.ts`): a headless chat or one whose adapter declares `promptlessAsk` launches with no prompt, any other interactive chat with the join note alone. The hand-off briefing (`sessions/handoff.ts`) and the note are never part of the launch: they go in as the new chat's first exact ask from the moved chat, with request id `move-<move id>` (`peers/move-briefing.ts`), led by the folder note when the launch carried none. The agent peer guard refuses that exact shape, `move-` and a UUID, as the request id of any helper request with `invalid_request`, so no chat can send the briefing's id or take it before the move does. That one ask is the moved chat's only authority over the new chat (`peerTargetAllowed`). Folder trust is never written on either kind: the target account's own answer is read and anything but trusted refuses `folder_trust_required`. With `stop_source` the row waits in `stopping_source` until the new chat reads `running` or `waiting_input` (read through the `new_session_id` index on that chat's status, never by scanning every move), then the source gets one exact queued stop (`PeerControl.moveStop`, event `peer_stopped` with `by: move`). The move reads `done` only when the stop is confirmed. A stop refused before it was sent records `failed` with `stop_refused`, and a stop sent whose exit is not confirmed records `failed` with `stop_uncertain`. Neither is sent again. The owner may cancel a pending move, a continue still reading its preflight (nothing has stopped yet, and the checks before the stop then refuse) or a waiting source stop (`POST /api/sessions/:id/peer/move/cancel`, §6). Events `peer_move_scheduled` ({move_id, kind, account_id, stops_source}) and `peer_move_done` ({move_id, kind, account_id, stops_source, status, error_code?, new_chat_id?}) go on the moved chat, and a transcript page asked with `peers=2` shows each as a `peer_move` marker, which says a continue stops the source. Request ids join the caller's namespace and are observed by request id with kind `move`.

`peer_turns` (fork migration F12, peer agents X13) holds one row per exact peer ask: the ask id, profile, caller placement, the caller's root, request id and body digest, the target chat, the runtime, turn, segment and expected ref (null until the turn is reserved, written inside the runtime turn admission transaction before the one send), created and deadline times, the status, whether the child was seen working (`child_busy`) and probably waited on its owner (`owner_waited`), `cancellation_attempted` (consumed before the one cancel, never cleared), an error code, the reply size, the settled time and, since fork migration F14 (peer agents X38), a nullable `reason`. Ids and codes only: no prompt or reply. Unique `(caller_session_id, request_id)` and `(runtime_id, turn)`. The table joins the turn union of `runtime-results/admission.ts`, so a peer turn never shares a number with a puddlang or huddle turn. Session and runtime ids are plain ids with no foreign key, so an ask outlives the chats it names. The daily ask count of a tree is a `COUNT(*)` read on `(root_session_id, created_at)`. A settled row never changes status again. `reason` is text with no CHECK: the store writes only a code of `PEER_ASK_REASONS` and reads any other value as `other`, and rows settled before fork migration F14 read null.

`peer_cancel_requests` (fork migration F13, peer agents X13 review) holds one row per cancel request of a peer ask: the caller placement, its request id, the ask id and the outcome it was answered (`cancel_sent`, `already_settled` or `cancelled_unsent`). Primary key `(caller_session_id, request_id)`, so every cancel id of an ask, not only the first, observes what it did. Fork migration F13 carries over the one cancel request F12 kept on each `peer_turns` row and drops those two columns.

## Two migration tracks

One SQLite file carries two migration counters (docs/roadmap/upstream-merge.md 1.1).
`user_version` counts upstream's migrations, listed in `db/migrations/`, which stays
the official repository's list and gains only upstream's own entries. The fork's
migrations live in `db/fork/migrations/` and count in `application_id`: its high half
reads `PF` (0x5046), its low half is the fork version, and 0 means fork version 0.
Any other `application_id` belongs to another application and is refused. A schema
is the pair (upstream, fork). A fresh database ends at (56, 16) today: upstream's
ceiling, then this build's fork ceiling (`FORK_SCHEMA_VERSION`). Upstream's entries
run first, then the fork's, each in its own transaction that also sets its counter.
No upstream entry writes `application_id` and no fork entry writes `user_version`.

The fork migrations were numbers 053 to 067 of the old single counter, with the same
SQL byte for byte:

| Fork                       | Was | Fork                          | Was | Fork                       | Was |
| -------------------------- | --- | ----------------------------- | --- | -------------------------- | --- |
| F01 runtime-limits         | 053 | F06 auto-continue-redecisions | 058 | F11 runtime-launch-origins | 063 |
| F02 auto-continue          | 054 | F07 session-unattended        | 059 | F12 peer-turns             | 064 |
| F03 session-launch-options | 055 | F08 huddle-completed-stop     | 060 | F13 peer-cancel-requests   | 065 |
| F04 project-kind           | 056 | F09 peer-links                | 061 | F14 peer-turn-reasons      | 066 |
| F05 continue-pending       | 057 | F10 peer-settings             | 062 | F15 peer-moves             | 067 |

F16 continue-switch (account switching K26.4) is the first entry with no single-counter
number: the legacy range ends at 067, so a legacy file is never read as holding it, and
no kept copy or legacy marker names it.

An official migration that made a table or column the fork track adds would make that
fork entry fail on every open (`duplicate column name`), so
`test/db/fork/official-names.test.ts` guards every one of them, not only the fifteen
legacy markers. It reads them from the fork track's own schema: every table the fork
migrations create, and every column they add to a table upstream's migrations make,
from a scratch database (`forkSchemaNames` in `test/helpers/db/official-names.ts`).
A later fork entry is covered with no list to keep (account switching, second check
P4).

**Opening.** `openDatabase` first classifies the file on its own read-only
connection, closed before the read-write one opens, so a refusal of the
classification never checkpoints log frames into the main file. A missing or empty
file is created fresh. A
**legacy** file, made by a fork build before the two tracks, has `application_id` 0,
a `user_version` of 53 to 67, no `accounts.command_flags`, and each old migration's
own table or column present exactly when its number is at most the counter. It reads
as the pair (52, n - 52). It is copied (below), then bridged in one immediate
transaction that sets `user_version` to 52 and `application_id` to its fork version,
after checking the counters again inside it. Nothing else changes: its schema is
already the schema of that pair. Then upstream's track runs, then the fork's. With
`migrate: false` (host maintenance) the file must already hold this build's pair,
and nothing is copied, bridged or migrated.

**The kept copy.** Before the bridge, a legacy file is copied with `VACUUM INTO`
from the read-only connection, committed log frames included, to
`puddle.db.before-fork-track-<n>` beside it, through a temporary `.partial` name.
Before the rename the copy must answer `ok` to `PRAGMA quick_check`, read back as
the same legacy file and hold the database's rows in each table: as many, and the
same values, compared by a digest of every row that ignores row order. A copy that
fails is removed and the open is refused. A copy that passes is given the database's
mode on POSIX, synced and renamed. Leftover partial copies and their `-wal`, `-shm`
and `-journal` files are removed at the next open.

An entry already at the name is checked the same way before it is trusted. One that
is not a regular file, or not a valid copy, refuses the open before any write, naming
the path: it must be moved away by hand. A valid copy with the database's rows,
compared the same way, is the copy and is not made again. A valid copy of another
state of the file, such as one left by an earlier legacy file at the same version, a
restored backup bridged again, or the same file after an earlier build wrote to it
when an open had stopped before its bridge, is kept, and the copy goes to the numbered name `<name>.2`, then `.3` and on
up to `.9`, which sort after the first. A numbered copy that matches is reused, so
repeated opens add none. When the first name and `.2` to `.9` all hold other
states, the open refuses. Puddle reads a copy only for this check and never deletes
it: it is the way back to a pre-merge build, by hand.

**Refusals.** Each says what it saw and that nothing was written. A refused file
keeps its logical content and both header words. It does not always keep its files
byte for byte: the read-only classification may create `-shm`, and `-wal` when
none exists, and a refusal raised after the read-write connection opened (the
counters changing between the two connections, or host maintenance on another
upstream counter) may checkpoint committed log frames into the main file when that
connection closes. The refusals are:

- an `application_id` of another application: "Database application_id N belongs to
  another application; it was not opened and nothing was written."
- an upstream counter above this build's: upstream's own "Database schema N is not
  supported by this daemon (maximum M); use a compatible daemon without restoring
  older application data."
- a fork counter above this build's: "Database fork schema N is not supported by this
  daemon (maximum M); ..." in the same words.
- a fork counter above 0 on an upstream counter below 52, or a single counter whose
  fork tables do not match it: "Database schema N does not match its fork tables
  (...); it was not opened and nothing was written."
- a file with both upstream's `accounts.command_flags` and fork tables (the
  classifier relies on no official migration naming a fork marker, which
  `test/db/fork/official-names.test.ts` checks), which a
  pre-merge fork build leaves when it runs on an official database: "Database schema
  N is mixed: a fork build ran on an official database, ...; it was not opened and
  nothing was written, and it needs a repair by hand."
- host maintenance on any other pair: "Host maintenance requires the current
  database schema; no migration was applied".

**Readers.** Every reader that compares a database with a ceiling compares the pair
through `db/fork/compare.ts` and the shared rules in `installation/fork-schema.ts`.
Startup huddle inspection, restart recovery and the update worker classify the file
read-only, never copying, bridging or migrating it. A checkpoint or restart record
written by this build carries `fork_schema_version` beside `schema_version`. One
without it was written by a pre-merge build and holds the old single counter, which
is checked against the database file and never trusted alone. The Windows CLI reads
both header words of page 1, from the log when a committed frame holds it.

**Windows upgrade readings.** A single counter of 57 to 67 with `application_id` 0
is a legacy fork file there. A single counter of 53 up to the newest upstream
migration this release carries (`UPSTREAM_SCHEMA_CEILING` in
`installation/fork-schema.ts`, 56 today) may be an official database as well, and
the header cannot tell them apart. Such a file refuses any candidate without fork
metadata, saying why, and a candidate with fork metadata must fit both readings:
upstream n for the official file and fork n - 52 for the legacy one. Before the
stop, the check bounds the schema from below by the running release's pair. While
the header is still a single counter, a legacy one of 57 to 67 or one of 52 or below
(as a merged open that failed inside upstream 053 leaves it), that bound keeps its
single reading, so a rollback to a build that opens the file unchanged is not
refused. The exact reading after the stop is checked again.

**Going back to an earlier fork build (unsupported).** This release's update checks
refuse a candidate without `FORK_CAPABILITIES.json` once the fork counter is above
0. An earlier CLI, update preflight or checkpoint reader compares one number: it reads
`user_version` (52 to 56) against the candidate's 67, and drops
`fork_schema_version` from a checkpoint. So it may accept such a build for any file
this release left, and that daemon starts after the running one has stopped. It runs
its old migrations from `user_version` + 1 to 67, one transaction each. On a file at
(u, n), with n 0 when `application_id` is 0, the first of them is fork entry u - 51.

- When n is above u - 52 the file already holds that entry. The migration finds its
  table or column and rolls back, the daemon refuses to start, and the file keeps its
  content and both header words. Selecting this release again opens it. A finished
  file at (56, 16) and a bridged one at (52, n) are such files.
- Otherwise the earlier build gets past its first migration. It may run to 67 with
  the fork tables and columns of the entries it skipped missing, or stop part way and
  fail at the same migration on every start: on (56, 1) and (56, 0) it stops at 57.
  With u above 52 this release then refuses the file, as newer when the fork counter
  is above 0 or as mixed when it is 0. A stop of this release part way through either
  track leaves such files: inside upstream's migrations above 52 on a fresh home or a
  legacy file of 53 to 56, or before the fork track's first entries. An official home
  at 53 to 56 reads the same. A file at (52, 0) is an official 052 home, which the
  earlier build migrates as its own.

`test/db/fork/earlier-build.test.ts` runs the old single-counter list on every pair
and checks this rule. The only way back to an earlier fork build is the kept copy of
a bridged home, put in place of `puddle.db` by hand with the daemon stopped. It holds
nothing written since the bridge. A home a merged build created, or an official one,
has no such copy.
