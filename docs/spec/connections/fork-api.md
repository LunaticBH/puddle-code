# API additions (fork)

Fork additions to the [specification](../../../SPEC.md). Each part names the SPEC section it extends. Upstream's topic files hold the base contract.

## 6. API surface

Extends SPEC §6.

Screen-checked writes (peer agents X42). The shared hook-based control
(`agents/interactive/control.ts`, with the gate in `input-gate.ts`) takes optional
composer rules from its adapter: `ready(screen)` says the bottom of the screen is an
idle composer with no dialogue, and `holds(screen, line, lineFeeds)` says the composer
holds the ask's paste, by its marker line `[puddle-turn:<id>]` or by a collapsed form the
adapter recorded for a paste of that many line feeds. Only a control given both the
rules and the owner's screen (X41) changes. After a launch or resume with no prompt, and
after any change to a new conversation once no launch turn is awaited, an input gate
holds the control not ready. One settle timer, 750 ms and provisional until XF24, runs
while the gate holds and is re-armed by each output chunk. When it fires the control
captures the screen, and the gate opens only when the revision is unchanged and the
rules call the screen ready. The recheck and the opening are one synchronous step. The
gate then calls `reportControlReady` once, and the owner publishes the quiet
`waiting_input` that a start with no prompt gets at `session_start`, when no status
signal came first. That idle read, and only it, leaves out the draft guard (X50,
`readyAtPrompt`): the gate opened on a ready composer that stayed quiet after any keys
the owner typed, so his keys before the composer was drawn do not leave a resumed chat
reading `running` until a native turn starts. Ask admission keeps the guard, so an ask is
still refused until then. A control without a gate keeps the guard in the idle read too.
The rules may add an optional `empty(screen)`, true only for a ready composer that holds
nothing (peer agents X52, D39). With it, owner keys that start no turn close the chat to
asks only while its composer holds text. Owner input with no native turn running starts
a draft watch on the gate, and input during a native turn starts it once that turn ends.
The watch shares the one settle timer: each key and each output chunk start the settle
time again, so a burst of keys costs one capture once the screen is quiet, and a capture
taken before a key opens nothing. When a settle capture is current, ready and empty, the
same timer runs one more settle time to confirm it, with no capture: only when no output
arrived in it does the control clear its draft guard and call `reportControlReady`, so the
owner publishes `control_ready` again. Output in that time, such as a late echo of the
owner's key, starts the watch again. This gives a slow echo one more settle time, a bound
and not a proof (XF24). A ready composer that holds text keeps the guard and the watch,
with no timer until output moves the screen. The watch is not the hold, so the idle read
and the published status do not change while the owner types. A native turn or a new
conversation ends the watch. Puddle never writes a key to clear a composer. An adapter
without `empty` keeps the guard until the next native turn starts, as before. A dialogue or a still screen wakes nothing, and an open gate runs no
timer. A settle capture that fails, such as a failed read of the screen store, arms one
more settle timer, at most three captures in a row, and then the gate holds until the
next output chunk. An ask first marks the control busy, then captures, and writes the paste only
when the revision is unchanged and the rules call the screen ready, with no await
between the recheck and the write. Otherwise the ask fails `Agent is busy, has a draft,
or is not ready` (reason `not_ready`) with nothing written, the control returns to its
earlier busy state and the gate holds again until a settled ready composer is seen. The
turn store has already admitted that turn, so it ends failed and is never sent again.
An abort before the paste writes nothing, not even the interrupt key. After the paste
the Enter waits for the echo: once at 50 ms and on each output chunk, with one capture in
flight at a time and one more after a chunk that arrived during it, the control writes
`\r` once when the revision is unchanged and `holds` is true. It never writes it on a
timer alone and never twice. If no turn starts within 15 seconds of the ask, it fails
`not_acknowledged` as before, whether or not the Enter was written, and the control
stays busy. A control without the rules keeps the paste and the blind Enter 50 ms later,
byte for byte. Only Claude Code passes rules (below), so every other agent keeps today's
writes. It is owner code that a new runtime pins, with no wire, capability or runtime
protocol change, and an older live owner keeps its blind Enter until it is restarted.

Claude Code's composer rules (peer agents X43, `agents/claude-code/composer-screen.ts`)
read the capture as plain text, as Claude Code 2.1.303 drew it on Windows in real run 2:
an upper rule, the composer, a lower rule, then a status row and a mode line. They read
the rows as drawn (X49): the upper rule fills the whole width and the composer row follows
with no line break, so a joined read finds no upper rule. A rule is
at least three `─` from the first column. Below the lower rule only blank rows and at
most three footer lines may sit (provisional until XF28). A footer line is any non-blank
row that is not a rule, a box edge or a numbered option line in the form the prompt
answer check reads. `ready` needs both rules inside the capture, a first line between
them that is `❯` or `>` alone or followed by a space or U+00A0, which 2.1.303 draws after
the mark (X49), and no line between them that is
an option line, a box edge, a paste placeholder or a `[puddle-turn:` marker. Lines above
the upper rule never refuse, so a reply with a numbered list or a notice box above the
composer does not. `holds` is true when the last text line above the lower rule ends with
the ask's marker, which needs no upper rule since a long paste pushes it out of the 32
captured rows. It is also true when both rules are inside the capture and the only text
between them is the one line `❯ [Pasted text #<n> +<k> lines]`, with one space or U+00A0
after the mark and `<k>` the paste's line feeds. Every other form refuses. The plain text cannot tell greyed suggestion text
from a draft, so a typed draft is covered by the control's draft flag instead. `empty`
(X52) is `ready` with exactly one row between the rules, the prompt mark alone with only a
space or U+00A0 after it. A draft, a blank line typed after the mark and a collapsed paste
are not empty. The dim hint Claude Code may draw in an empty composer, and its greyed
suggestion text after a reply, read as text, so a composer showing either keeps the draft
guard until a native turn starts. So does a prompt the Up key recalls from history. The
interactive Claude Code control passes these rules, so a chat launched or resumed with
no prompt takes peer, puddlang and huddle asks only from a settled composer. A launch
with a prompt is held by its launch turn as before. The Claude job reattachment passes
no rules and keeps the blind Enter. The adapter declares the rules as `composerScreen`.

Since fork 107 (peer agents X6) `spawn` takes optional `model` and `effort`.
A standalone programme passes them to `SessionService.create`, which checks them as a
start does (§5, Model and effort) before any row exists and stores them with the chat.
The launch and every resume reuse them. Omitting both sends what a spawn always sent.
In a huddle they must match a node binding (Model and effort on huddle spawns, above).

After `DELETE /api/profiles/:id                  # 409 while sessions are non`:

```text
                                             # fork 87: then 409 profile_has_history {details: {conversations, archived_chats}} while the profile holds
                                             # agent conversations or archived Claude app chats, unless `?history=delete` (strict query, else 400
                                             # invalid_query). The message names both counts and says confirming needs a newer Puddle. With the
                                             # query: its history import is cancelled and awaited, then its history worker drained, then rows and
                                             # folder go. Counts: the catalogue's row count (or, at 0, at most 1000 store entries of transcript
                                             # files), and the archive manifest header's `chats` (else at most 100000 chat file names), §11.
                                             # `details.partial: true` when a walk stopped at its bound: the counts are a floor ("at least")
                                             # X3: `details.importing: true` while an import is staged, uploading or running (refused too),
                                             # and `partial` when a link or other entry stands where the archive goes. Confirmed: the folder
                                             # is renamed to its sibling profiles/.deleting-<16 hex>-<id> first (409 profile_folder_busy, or
                                             # 507 storage_full, nothing changed, when it cannot be), then rows, then its files removed without
                                             # blocking the daemon. 200 {files_left: true} instead of 204 when some stayed: the next deletion
                                             # or a purge removes them. A row deletion that fails after the move puts the folder back, or
                                             # answers 500 profile_folder_stranded when it cannot: the next deletion puts it back
```

After `GET  /api/profiles/:id/settings   PATCH (profile-scope settings JSON —`:

```text
           # PATCH refuses an invalid merged result with 400 invalid_request (fork 47); a changed transcriptRetentionDays is applied to every account of the profile (§5)
           # turning sharedAgentConfig on (fork 48) seeds profiles/<id>/shared/<agent>/ and copies it into every account before the reply (§5)
           # historySkill (fork 92, default true, synced): the past-chat search skill's switch, refused with 400 when it is not a boolean. A change revokes or re-checks the profile's history grants, then installs or removes the skill's copies in the profile's Claude Code accounts, before the reply (§2 Local security, §5 "History skill"). The UI has no control for it yet (§11 Settings)
           # autoContinue and autoContinueTemplate (fork 53, §5 Auto-continue): a sent autoContinueTemplate whose first non-blank character is "-" is refused with 400 invalid_continue_prompt
           # On a Windows host one the launch would refuse (a line break, %, ! or " for an agent that starts through cmd.exe, or past the prompt budget) is refused with the same code and a message naming the reason
           POST /api/profiles/:id/shared-config/apply                              # (fork 49) apply the shared folder to every account now → {accounts: [{account_id, agent_type, items: [{category, name, state, changed, account_sha256?, shared_sha256?}], error}]}
           POST /api/profiles/:id/shared-config/adopt {account_id, category, name} # "Make this the shared version": copy that account's item into the shared folder, then apply → same reply, every account
           POST /api/profiles/:id/shared-config/reset {account_id, category, name} # "Use shared": overwrite that account's item with the shared version → same reply, that account only
           # (fork 50) adopt and reset also take optional expected_account_sha256 / expected_shared_sha256, the digests the owner reviewed (null: that side had no file);
           # a side that no longer holds its digest is 409 shared_item_changed and nothing is written. Items carry each side's digest after the pass (null: no file, left out: not read)
           # names, states and digests only, never content. 409 shared_config_off while the setting is off. 404 for an account of another profile or an item the agent does not manage.
           # claude-code mcp_servers items (shared MCP servers): adopt copies one server into shared mcp.json, reset answers 404
           # 409 shared_item_absent (nothing to copy from), shared_item_conflict (a symlink, directory or oversized entry), shared_item_changed (a side changed meanwhile, nothing discarded),
           # foreign_config_dir, corrupt_ledger and ledger_contended (another writer kept changing the ledger before anything was written).
           # A ledger write that fails after a file was replaced is logged, not refused: the reply reports the write, and the next apply records it. Local/SSH only, not on the remote allowlist (§5)
           # apply answers 400 invalid_shared_config, writing nothing, when the shared folder holds an overlay Puddle refuses (claude-code: a settings.json that is not a JSON object,
           # a symlink, or a key among hooks, statusLine, cleanupPeriodDays, __proto__, or a value a known Claude rule refuses). The message names the key, never its value
           GET  /api/profiles/:id/parity?agent=<id>             # (fork 54, §5 Profile parity) per account of that agent: {account_id, label, logged_in, login_check, retention_days, usage, config, connectors}
           # live scrubbed login check after the retention floor (a check that times out, exits non-zero or prints no readable answer is login_check failed, never logged out);
           # usage windows, live report and remaining capacity; every shared config category, names, states and digests only
           POST /api/profiles/:id/parity/connectors?agent=<id>  # (fork 54) on request only: connector names per logged-in account and what each lacks → {agent_type, connectors_url, accounts: [{account_id, connectors}]}
           # 400 without agent, 404 for an unknown profile or agent. Local and SSH only.
           GET  /api/profiles/:id/history-skill  # (fork 94, §5 History skill report) per Claude account the skill's state → {enabled, shared, accounts: [{account_id, label, state}], accounts_cut}. Computed on each read, it writes nothing. 400 for any query, 404 unknown profile, 503 host_maintenance while the profile is being deleted. Local and SSH only.
```

After `GET  /api/profiles/:id/untitled/:name   PUT {content}   DELETE      # `:

```text
           POST /api/profiles/:id/history/imports         # fork 87, local/SSH: a Claude app export upload → 202 HistoryImport {id, profile_id, account_id,
                                             # state, phase, done, total, bytes, error}. Multipart: one `account_id` field, an account of this
                                             # profile (else 400 invalid_account / account_required), then 1 to 8 file parts, streamed into the
                                             # import's staging as part-<n>.zip (mode 0600, the browser's name never read). Storage admission
                                             # before the first byte, using a declared length. A ninth part, a part past 2 GiB or a body past
                                             # 8 GiB is 413 history_import_too_large {limit} as the bytes pass. A part not starting with a ZIP
                                             # signature is 400 history_import_not_zip. 409 history_import_running, 503 host_maintenance during a
                                             # pause or deletion, 507 storage_full. A body without Content-Length is 411 length_required before
                                             # anything is staged. The free space is probed as the bytes pass, at most every 64 MiB and closer
                                             # as the floor nears, and the upload stops with 507 storage_full before the volume would fall
                                             # under 256 MiB. No byte from the client for 10 minutes ends it with 408 history_upload_idle. Time
                                             # the daemon spends on bytes it has (a free-space probe, the parser, a staging write) does not
                                             # count. A staging file error is 500 history_import_failed and a form the parser cannot read 400
                                             # invalid_upload, both with a fixed message and nothing logged. Any other error is a defect: 500
                                             # history_import_failed, logged by its kind alone (such as TypeError). The import runs outside the request and never holds host
                                             # admission. A failed, cancelled, disconnected, idle or paused upload or import leaves no staging,
                                             # and a request that ends before it is staged frees the profile at once.
                                             # Neither the daemon, the frontend gateway nor Vite in development limits how long a whole request
                                             # takes (Node's requestTimeout is 0 on all three): a multi-hour SSH upload is not cut. This is kept
                                             # on purpose (X2). All three listen on loopback only. headersTimeout still bounds the headers and
                                             # keepAliveTimeout an idle connection, and the upload, the one route with a long body, has its
                                             # own 10 minute idle bound. A credential does not bound a body: Node keeps reading and dropping
                                             # the body of a request it has already refused, so the daemon gives a 401 or 403 whose body is
                                             # still arriving 30 seconds for it to end, then closes the connection. What stays open: on the
                                             # daemon, a local process with a credential can keep one request's body slow for as long as it
                                             # likes. On the frontend gateway and Vite, which run on the client machine, any local process can,
                                             # with or without a credential.
           GET  /api/profiles/:id/history/imports         # fork 87, local/SSH: {running, last}, this daemon's running import and the last that ended.
                                             # An import that ended with a worker reply takes its final `done` from that reply's counts,
                                             # never from the last progress event, which may be dropped. A report read after a restart counts the same way.
           GET  /api/profiles/:id/history/imports/:import # fork 87, local/SSH: {import, report}. The report is read from reports/<id>.json, at most 4 MiB,
                                             # strict and bounded (1000 skipped and 1000 unread rows), counts and fixed codes only, null while
                                             # running. Its `members` says what the reader met: conversations read in all, members cut part-way
                                             # with the items read, members of the wrong shape (1000 rows shared, the rest counted) and members
                                             # that could not be opened, named only as conversations.json, projects.json, projects/*.json or
                                             # memories.json. An entry whose bytes fail its CRC-32 counts as cut at its end. An import that read
                                             # no conversation and found no whole conversations.json fails with history_import_unreadable. A
                                             # whole, empty one completes. 400 invalid_import, 404 not_found
           DELETE /api/profiles/:id/history/imports/:import # fork 87, local/SSH: cancel at the next message or write, or the upload at once → 204, idempotent
           GET  /api/profiles/:id/history/archive?cursor=&q=&limit= # fork 88, local/SSH: {chats, total, matched, next, rebuilt}. Read in the history
                                             # worker: at most 200 chats, newest first by updated, created, uuid. q (1 to 200 chars) is a
                                             # case-insensitive plain substring of the title, matched here. Each chat lists at most 50 continued
                                             # projects, `continued_cut` saying when there were more. The daemon then keeps
                                             # only those that are still chat projects of the profile (M16c): a record is a
                                             # cache, and a cut list stays cut. The worker keeps the parsed manifest
                                             # until the manifest or the conversations folder changes, or another task starts, or it ends. A missing
                                             # manifest is rebuilt and a corrupt one kept beside. A readable one is reconciled with the chat files:
                                             # a file it lacks is adopted, an entry whose file is gone dropped, and the chats `manifest.pending` names
                                             # read again (`rebuilt.reason` `reconciled`). `rebuilt` names what was lost, once: a rebuild or
                                             # reconcile the history index's pass did first is kept in `manifest.rebuilt` and said by the next
                                             # list. A reconcile whose manifest
                                             # write stays busy still answers, and the next list writes it. 409 history_archive_newer, 400
                                             # invalid_range for a foreign cursor, 503 history_busy after two seconds behind an import, or when
                                             # a rebuilt manifest cannot be written.
           GET  /api/profiles/:id/history/archive/:uuid?from=&before=&part=&limit= # fork 88, local/SSH: {chat (header), total, first, last,
                                             # messages}. At most 100 messages and 256 KiB, forward from `from` or backward ending at `before - 1`
                                             # (exclusive). Each message is typed parts (prose, thinking, tool-call, tool-result, attachment,
                                             # unknown) with offset, length and shown, and its `first_part` index. Fences over 64 KiB are cut. At
                                             # most 1000 parts, and a message sent alone stops at the part that spends the page: `rest`
                                             # {offset, length, part} names the next part, read with `from=<n>&part=<part>`. Found at the .offsets
                                             # records, each checked against its marker. Stale offsets are rebuilt in the worker. 400
                                             # invalid_chat or invalid_query, 404 not_found, 409 history_path_unsafe for a file of the wrong
                                             # type, 503 history_archive_changed when the file changed while read, history_busy, and on every
                                             # archive route host_maintenance while the profile is being deleted. The manifest is not read
                                             # here, so a newer archive format is refused by the list only (409 history_archive_newer).
                                             # The header's optional `account_id` (fork 95) is the import account's id when the manifest records it
                                             # for this version of the chat, else null. Only this route fills it: the reader does not.
           GET  /api/profiles/:id/history/archive/:uuid/block?offset=&length= # fork 88, local/SSH: at most 256 KiB inside one part,
                                             # application/octet-stream, as a download with nosniff, `x-puddle-part` naming the part's type.
                                             # A fence's bytes come raw. Prose comes with the escape removed from each line starting inside the
                                             # range, so it can be shorter than length: the next range still starts at offset + length. 400
                                             # invalid_range otherwise.
           GET  /api/profiles/:id/history/archive/:uuid/artifacts/:n # fork 88, local/SSH: recovered artifact n as text/plain, at most 16 MiB
                                             # (413 artifact_too_large), attachment, nosniff, a sandboxing CSP, no-store.
                                             # 400 invalid_artifact for a number that is not positive decimal, 404 when it has no file.
                                             # 409 artifacts_held when the folder belongs to another version of the chat.
           GET  /api/profiles/:id/history/archive/:uuid/continue/preflight?account_id=<n> # fork 95, local/SSH: what a continue of
                                             # this chat with this account would meet, changing nothing: `historyContinuePreflightSchema`. Each
                                             # field is read, or `unknown` with a reason. The cost is counted in the history worker within 2 s and
                                             # kept in memory by chat, source digest and chat file identity. A search of the same profile during
                                             # that count can answer `history_busy`. Refusals: 400 `invalid_id`, `invalid_chat`, `invalid_query`,
                                             # `foreign_account`, `unknown_agent_type`, 404 `not_found` (profile, account or chat), 409
                                             # `continue_unsupported` and `history_path_unsafe` (reading the chat), 503
                                             # `history_archive_changed`, `host_maintenance` and `history_unavailable`.
           POST /api/profiles/:id/history/archive/:uuid/continue # fork 96, local/SSH: {name, account_id}, at most 4 KiB (413
                                             # request_too_large). Checks with no write and answers 202 with `historyContinueSchema`, the
                                             # work running after it. Refusals are the keys of `HISTORY_CONTINUE_REFUSALS` with their statuses.
                                             # Any other refusal code, or a listed one with another status, becomes 409 agent_launch_failed.
           GET  /api/profiles/:id/history/continues # fork 96, local/SSH: {running, last}, in memory only.
           DELETE /api/profiles/:id/history/continues/:continue # fork 96, local/SSH: cancel, 204 (also once ended). 400 invalid_continue,
                                             # 404 not_found, 409 history_continue_committed once the project is registered.
           GET  /api/projects/:id/continued # fork 96, local/SSH: {continued: {uuid, built_at} | null} from the chat project's own
                                             # history/source.json. Null for a code project, a removed or part-way source.
           GET  /api/projects/:id/memory    # fork 97, local/SSH: every memory place of the project, {project_id, shared_config,
                                             # agents: [{agent_type, state, reason, places, refused}]} (§5 "Project memory").
           GET  /api/projects/:id/memory/:place/:name # fork 97, local/SSH: one file, {place, name, size, mtime_ms, text,
                                             # shown_bytes, sha256, read_only, editable}. The name is matched byte for byte.
           PUT  /api/projects/:id/memory/:place/:name {text, expected_sha256} # fork 97, local/SSH: replace an existing editable
                                             # file, {size, mtime_ms, sha256}. 400 invalid_id, invalid_request. 413 invalid_request
                                             # past the body limit. 404 not_found (details.cut past 4,096 entries). 409
                                             # memory_changed, memory_busy (details.cause live or file_in_use), memory_read_only
                                             # (details.reasons). 503 memory_unavailable. 507 storage_full. 403 for a remote lease.
           POST /api/projects/:id/artifacts/chats {mode, worktree, file, account_id, title, link?} # fork 98, local/SSH:
                                             # one artifact chat (§11 "Chat projects", "Artifact chats"), 201 {session}. mode is
                                             # publish, republish, update or save-live. 400 invalid_request, invalid_id,
                                             # unknown_worktree, invalid_artifact_file (details.reason outside, link, missing,
                                             # not_file, type, too_large), invalid_artifact_link (details.reason required,
                                             # not_artifact, claude_app, unexpected), foreign_account, artifact_chat_unsupported,
                                             # artifact_prompt_unsafe (Windows, agent through cmd.exe) and the create refusals.
                                             # 409 account_logged_out (details.login), agent_launch_failed, folder_trust_required
                                             # (details.reason no_source or busy). 413 past 64 KiB. 403 for a remote lease.
           GET  /api/profiles/:id/history/search?q=&scope=&project=&limit=&client= # fork 89, local/SSH: past-chat search,
                                             # {conversations, coverage, cut, partial, project_cut}. q is 2 to 200 characters after every
                                             # control character becomes a space and the ends are trimmed. scope all|chats|archive (default
                                             # all), project a project id of this profile, limit 1 to 20 (default 20), client a key of at
                                             # most 32 [A-Za-z0-9_-]. A repeated or unknown key is 400 invalid_query. At most 20
                                             # conversations, best first, each with its title (title_cut), updated time, kind chat|archive and
                                             # 1 to 3 hits {role, at, snippet (at most 300 characters), marks [[start, length]] in UTF-16
                                             # units, target}. A target is {kind:'session', project, session, cursor} for a chat a placement
                                             # holds (the newest not archived, else the newest archived, one in `project` first),
                                             # {kind:'conversation', agent, ref, cursor} for one none holds, or {kind:'archive', uuid,
                                             # message} (null for an artifact no message names). The cursor is an entry cursor of the
                                             # transcript route. Runs in the history worker, only inside an index window: the index's own
                                             # tokenizer builds the expression, each word a quoted phrase, the last token whole (1
                                             # character), a prefix (2 or 3) or the whole word and then the words it starts (4 or more).
                                             # The probe streams the newest rows first, keeps at most 20,000 in 500 ms, and ranks with
                                             # bm25 only when it saw every match and they were at most 20,000. Otherwise by time. Two or
                                             # more terms that are each in more than 10,000 rows are probed one term at a time in rowid
                                             # windows, newest first, and then never ranked. Every hit is read back from its transcript or
                                             # archive chat and checked again before it is returned, and a conversation whose rows only
                                             # start a partly typed last word is left after three of them (forty in one search).
                                             # cut: not every match was looked at. partial: a match could not be checked this time, or the
                                             # read-back bounds (120 reads, 60 sources, 16 MiB) ran out, keeping the hits already checked. project_cut: the project holds more
                                             # than 2,000 conversations. coverage {known, caught_up, parked, building, stopped}. Two
                                             # searches of a profile run, eight wait, the next is 503 history_busy, as is one the worker has
                                             # not started two seconds after admission, or one with no index window. 400
                                             # history_query_empty when no word has a token, 404 for an unknown profile or a project of
                                             # another, 409 history_superseded for an older search of the same client, 503 history_slow past
                                             # its two seconds in the worker, 503 history_unavailable when the index cannot be opened, and
                                             # host_maintenance while the profile is being deleted. The query is never logged.
           GET  /api/profiles/:id/history/resolve?link=<link> # fork 90, local/SSH: where a past-chat link opens,
                                             # {result:'target', target} with a search hit's target, or {result:'moved'}. One `link` key, a
                                             # puddle://chat or puddle://archive link of at most 512 characters, anything else 400 invalid_query.
                                             # A link naming another profile is 404 as an unknown profile is. A chat link opens the
                                             # conversation's placement (chosen as search chooses it) or the conversation itself, with the
                                             # cursor of the record's line, found by the worker in the index. A record not indexed yet has its
                                             # one source caught up by the index builder, for at most 10 s, then is looked up once more.
                                             # `moved` only when Puddle knows: no conversation, a missing one, one the index's source rules
                                             # refuse, or no indexed message with that record uuid after its source was caught up. A record
                                             # holding only thinking or a tool call has no row, so a hand-typed link to it is moved too. An
                                             # archive link reads one message: a chat not in the archive or a number past its count is moved.
                                             # One resolve of a profile runs, four wait, the next is 503 history_busy, as is one waiting two
                                             # seconds for its slot or its lookup, one with no index window, or a source not caught up in
                                             # time. 503 history_unavailable when the transcript cannot be read now (a passing fault, a
                                             # missing file, a deferred catch-up). Never moved for a passing fault. The link is never logged.
           GET  /api/profiles/:id/history/conversations/:agent/:ref/transcript?before=&after=&limit= # fork 90,
                                             # local/SSH: a page of a conversation in the session transcript route's page shape, with no
                                             # events. The query is that route's, without the subagent `agent` field (400
                                             # transcript_invalid_request with it). A bad :agent or a :ref over 128 characters is 400
                                             # transcript_invalid_request before any lookup. It serves only a conversation that may be an index
                                             # source, of an agent with a transcript hook, and checks its file as the index does (no link, no
                                             # conflict copy, inside the profile's folder). Every refusal is the same 404 {code:'not_found',
                                             # message:'No such conversation'}. A passing fault is 503 history_busy (deferred locate) or
                                             # history_unavailable, never 404. File read errors keep the session route's transcript_* codes.
                                             # Needs no index window and no worker.
```

After `# plus `binary` and `available` (is that executable on the daemon's PA`:

```text
                                             # fork 63: optional `launch_options` {models: [{value, label}], efforts} (§5 Model and effort)
                                             # fork 104: a model entry may carry its own `efforts` (§5 Model and effort)
                                             # fork 113: Codex carries one too, and efforts include ultra and persistent
                                             # fork 84: optional `account_import` {example?}, only for an agent whose accounts can import a config dir
                                             # fork 85: optional `single_account` {note}, for an agent with one sign-in per computer user
                                             # fork 86: optional `skip_downgrade_check: true`, for an agent whose resume or switch that turns skip-permissions off the host may refuse (§11)
```

After `Accounts   GET  /api/accounts?profile=…      POST /api/accounts {profi`:

```text
                # fork 85: a second account of an agent with `single_account`, in any profile → 409 single_account (§5)
```

After `POST /api/accounts/:id/login      # spawns interactive login PTY; UI a`:

```text
                                             # fork 83: the login watch starts, or checks at once when the PTY was already running
           POST /api/accounts/:id/login/close  # fork 83, local/SSH: the login dialog closed. Checks the sign-in now → {logged_in, login_state, running}.
                                             # A new sign-in ends the agent (login_state signed_in). Otherwise it keeps running, watched, for LOGIN_KEEP_OPEN_MS without a viewer
           POST /api/accounts/verify {profile_id}  # fork 83, local/SSH: 202 {checking}. Background re-check of the profile's accounts, at most once a minute each
```

After `GET  /api/accounts/:id/usage      # session counts + last activity (pu`:

```text
                                             # fork 66: answers at once from the last reading and never waits for the agent. agent_usage_at, subscription.captured_at and subscription_state (current | refreshing | unavailable) say how old it is. current only while the windows are fresh, so stale windows no read could replace are unavailable. A stale value starts one background read per account, and the WS `account` message follows when it ends. Local/SSH only
                                             # fork 82: agent_usage counts only the turns this account answered. Optional agent_usage_shared counts the turns it or another account of the profile answered, where Puddle cannot tell which ("Account usage attribution")
```

After `POST  /api/repos/:id/fetch         # manual fetch now; path must be an`:

```text
                # Windows daemons (fork 69): POST /api/repos answers 400 unsafe_repository, with git's own message, when git's
                # safe.directory ownership check refuses the repository; a repository is registered under its canonical native
                # spelling, so another case or separator re-registers the same one. Only this manual fetch may prompt through
                # Git Credential Manager; project-open, periodic and create-time fetches run with prompts switched off.
```

After `DELETE /api/repos/:id/worktrees?path=            # prune a worktree di`:

```text
                # Windows daemons (fork 69): 409 worktree_busy with details.cause 'open_handle' while another programme holds the tree open
```

After `GET  /api/projects/:id            # detail incl. sessions with status`:

```text
                # 28.43, local/SSH: ?overview=open|list returns {project, overview: {columns, rows}} instead of
                # sessions (open adds settings and projects). Fork 120: with fork_columns=1 the overview also
                # carries fork, one object per row holding the fork fields upstream leaves out
                # (agent_session_ref, agent_model, agent_effort, peer_control, peer, limit_reached_at,
                # pending_prompt, account_switching). Upstream columns stay upstream's, and an absent
                # field stays absent, so null keeps its meaning. The web asks for it over SSH only
```

After `# otherwise the request is rejected (400) — enforced server-side, no C`:

```text
                # Windows daemons only (fork 68): an interactive agent's first prompt, after the launch text
                # it may get (onboarding preamble or concurrency note), must fit 24,000 characters as quoted
                # on a command line (Windows caps one at 32,767), else 400 prompt_too_long before any
                # worktree, session row or launch intent exists (headless prompts go on stdin and are not measured)
```

After `POST /api/sessions/:id/resume | /kill                # lifecycle`:

```text
                # fork 110 (peer agents X14): kill, like archive, then stops the `caller`-lifetime chats this chat
                # started, at every depth (the caller-end rule, D17, Agent peer routes above)
           POST /api/sessions/:id/prompt/answer {prompt_id, choice: approve|deny}   # fork 61 → {sent: true}
                # once the owner typed the dialog's digit after its screen check (§5 Answer with a screen check).
                # 409 prompt_changed | prompt_not_on_screen | prompt_unchecked | prompt_unsupported typed nothing.
                # 502 prompt_uncertain: not sent again. Never retried. Local/SSH only
           GET  /api/sessions/:id/agent-settings   # fork 64 → {model, effort, choose, launch_options?}
           PUT  /api/sessions/:id/agent-settings {model: string|null, effort: string|null}   # fork 64, same reply
                # stores the whole choice and never touches the agent (§5 Model and effort). choose:
                # available | agent_unsupported | runtime_outdated. 400 launch_options_unsupported for a
                # terminal, huddle or an agent without a catalogue, 409 when the selected runtime release
                # does not name the agent, as create (clearing both stays allowed). Local/SSH only
                # fork 104: 400 effort_unsupported {details: {efforts}}, as create
                # create, resume, runtime restart and migrate answer 409 retention_unconfirmed when the pre-launch step (§5)
                # cannot confirm the transcript retention floor in the launching account; nothing changes
           PUT  /api/sessions/:id/peer-control {peer_control: boolean|null}   # fork 105 (peer agents X7) → Session
                # the chat's own peer switch, null to follow the profile's peerControl (§11). Stored only, never
                # touches the agent. 400 peer_control_agent_only for a terminal or huddle. Local/SSH only
           GET  /api/sessions/:id/peers      # fork 108 (peer agents X12) → {chats, more}: the chats this chat
                # started, continued or adopted in its profile, live or archived within 24 h, newest first, at
                # most 100, each as the caller's `chats` lists it, unsent_prompt included (fork 114). Read only when
                # the owner opens the list.
                # Local/SSH only: profile access has no rule for it, so a remote lease gets its default deny
           POST /api/sessions/:id/peers/stop   # fork 110 (peer agents X14) → {chats: [{chat_id, outcome}]}: "Stop
                # chats this chat started". One exact stop for every chat below this one, `independent` ones
                # included, taken-over ones too, as the caller's stop sends it (by owner), and each open ask ends
                # once. Each stop checks the request's lease again at its dispatch. Not gated on the peer switch. 404
                # when the chat is unknown. Local/SSH only, as above
           POST /api/sessions/:id/peer/move/cancel {move_id}   # fork 117 (peer agents X16) → {move_id, cancelled,
                # status}: the owner cancels the chat's pending move, or a hand over still waiting to stop its
                # source, which keeps the source. 404 move_not_found for another chat's move. Local/SSH only, as above
           GET  /api/sessions/:id/peer/move/:move_id/note   # fork 118 (peer agents X22) → {move_id, note}: the
                # note a move of this chat carries, read only when the owner opens it under the move's marker.
                # Writes nothing. The note is in no event or marker. 404 move_not_found for another chat's move.
                # Local/SSH only, as above
           POST /api/sessions/:id/peer/hand-back   # fork 116 (peer agents X17) → Session: the owner hands a chat
                # he took over back to the chat that started it. It clears `peer.owner_took_over` and rotates the
                # chat's grant, so it is scoped again. A chat not taken over changes nothing. 404 when the chat is
                # unknown, 409 peer_no_caller when no other chat started it. Local/SSH only, as above
```

After `# 512 MiB actual-byte per-request cap (413 `upload_too_large`), enforc`:

```text
           POST /api/worktrees/:sid/upload?destination=uploads  # fork 62, local/SSH only: chat attachments (chat mode C26) → {files, uploads_tracked?}
                # needs a session and takes no `dir` or `root` (400 `invalid_destination`, as is any other destination value); files land flat in the worktree's own uploads/,
                # created on first use; a link or file named `uploads` is 409 `uploads_not_a_directory`, checked before the body is read, again after the git exclusion
                # (which may wait for the Git lock) and around every exclusive create; a request that fails partway removes the files it already wrote;
                # each name keeps only its last path part (either separator), letters, digits, `.`, `_`, `-` and space (anything else becomes `_`), drops leading and
                # trailing dots and spaces, suffixes Windows device names (`CON_.txt`) and is cut to 120 bytes keeping the extension; a taken name becomes `report-2.pdf`
                # (exclusive create, never overwrites or follows a link; 409 `upload_name_taken` after 1,000 tries); 64 MiB per file, 128 MiB and 20 files per request (413)
                # before the first file is written, `/uploads/` joins `<git common dir>/info/exclude` once, anchored to the root, unless this worktree's index tracks a
                # file under uploads/: the tracked check runs in the calling worktree on every attachment, and `uploads_tracked: true` reports it; the exclude file is
                # shared by all worktrees, so a line another worktree wrote stays and still hides new untracked files beside the tracked ones; a failure leaves it absent
                # fork 65: in a chat project nothing is excluded, so attachments stay visible and searchable, and the reply carries no `uploads_tracked`
```

After `POST /api/worktrees/:sid/delete {path}           # recursive remove — `:

```text
                # Windows daemons (fork 70): absolute paths answered canonical and native (C:\x, stored case), relative ones with /.
                # Either separator and ~\ are accepted, and a bare C: root browses the drive root. resolve 404s UNC/device paths
                # outside the target without opening them. A drive root lists held-open system files (pagefile.sys) with size null,
                # and a directory zip leaves them out. create/PUT/rename/copy/transfer destinations and uploads refuse names Windows
                # cannot store with 400 invalid_name before writing. rename/delete/move held open or denied → 409 path_busy
                # {details.cause: EBUSY|EPERM|EACCES}. A cross-volume move first proves its source can go, and answers 409
                # source_not_removed {details.cause} when the copy succeeded but the source could not be removed. Fork 71: should the
                # probe rename back fail (for about ten seconds, or because a new entry took the original name, never replaced), it
                # answers 409 source_stranded {details.cause, details.probe} naming the absolute probe path, having copied nothing.
                # Delete and move retries wait asynchronously. A case-only rename of one entry is allowed. POSIX daemons are unchanged
```

After `POST /api/worktrees/:sid/git-push                  # {repository, set_`:

```text
                # git failures answer 409 git_failed with git's stderr; Windows daemons (fork 69) answer 400 unsafe_repository instead
                # for git's safe.directory refusal. On Windows, pathspec lists and commit messages reach git on stdin, clear of the
                # 32,767-character command line, and every git call runs git.exe from PATH with core.longpaths enabled
```

After `{t:'subscribe-status'}                       # sidebar live updates`:

```text
  {t:'subscribe-transcript', session}          # fork 57: follow a session's transcript (local/SSH, at most 16)
  {t:'unsubscribe-transcript', session}        # fork 57: stop following it
```

After `{t:'replay',  session, term, data, before?, checkpoint?, continued?}  `:

```text
                                               # (fork 56: an observe attach's replay adds cols, rows when known)
```

After `{t:'renamed', session, title}                # title changed (UI renam`:

```text
  {t:'agent-prompt', session, pending_prompt?} # fork 60: the session's pending_prompt changed (absent: unknown,
                                               # null: none open), local/SSH only until chat-mode C33
```

After `{t:'sessions-changed', project_ids}          # catalogue-created/recov`:

```text
  {t:'transcript-changed', session}            # fork 57: a followed transcript grew, pull after=<newer>
  {t:'transcript-reset', session, reason}      # fork 57: truncated, replaced or missing, reload the newest page
  {t:'transcript-subscribed', session}         # fork 57: the one reply to a subscription that is followed now
  {t:'transcript-unavailable', session, reason} # fork 57: the one reply to a refused subscription, busy or refused
  {t:'history-import', profile_id, import}    # fork 87: an import's state, at most four a second per import, the final state always sent
  {t:'history-changed', profile_id}            # fork 87: an import that ended changed the profile's archive, once at its end
  {t:'history-index', profile_id, coverage}    # fork 89: the search index's coverage {known, caught_up, parked, building,
                                               # stopped}, at most once a second while it builds, always when a window ends
                                               # (all three to every local/SSH status subscriber, dropped for remote leases and by the connector)
  {t:'history-continue', profile_id, id, state, step, progress} # fork 96: a continue's state, at most four a second while it
                                               # runs, the final state always sent (local/SSH only, dropped like the three above)
```

**Live transcript hints** (fork 57, chat mode C11): `subscribe-transcript` follows one session's transcript through the daemon's shared followers (§5, "Chat transcript projection"). Hints only, never entries: the browser pulls pages from `GET /api/sessions/:id/transcript`. Hints are held for 100 ms and sent as one per session per connection, a reset winning over changes, so a burst of writes costs one pull. A connection holds at most 16 subscriptions, a repeated one is kept as it is, and closing the socket releases them all. Each subscription gets exactly one reply, in order: `transcript-subscribed` when the session is followed (a repeat included), or `transcript-unavailable` with `reason` `busy` for a seventeenth subscription or a host already following 64 sessions, and `refused` for an unknown session, a host without followers and a remote profile lease (also refused by the connector until roadmap chat-mode C33). A refusal names its session and never uses the generic `error` message. Following holds no writers, so maintenance does not refuse subscribing or unsubscribing. Every message here carries `session`, so profile scope would hold it to the owning profile.

**Observe attaches and warm terminals** (fork 56, chat mode C6): an `attach` either claims the PTY's size with `cols` and `rows`, or observes with `observe: true` and no size. An observer gets the replay and live output and may type, but the daemon never resizes the PTY for it, on the legacy PTY path or through an independent owner, and it answers device queries only when no sized viewer is attached. Its replay carries the PTY's `cols` and `rows` when the daemon knows them: for an independent owner, the size its live state reports when the daemon inspects it just after the snapshot. Without a connected owner, or when that inspection fails, the replay carries no size and the browser keeps its own grid. A web terminal whose container has no size (a hidden pane) attaches as an observer on a fork 56 host, shows the replay at the PTY's own grid, and claims the size only at its first real fit. Hidden again, it yields the size, so a later re-attach observes again. A session tab shown as a chat keeps its terminal warm: the pane's active chat tab stays attached and unpaused in the hidden parking area with its input encoder registered, while background tabs still pause. Whether a warm observer follows a resize another viewer makes later was not checked: no message tells viewers about a resize. Remote leases may observe as well, since observing is narrower than a sized attach.

A chat's transcript pages and the move dialog's review queue with the session
lists, ahead of sidebar polls. Session, switch and peer events arrive on the
WebSocket and are not paced.

A return to the window reads only what asks for it by name. The query client's
default is `refetchOnWindowFocus: false`. WebSocket events and the client's own
invalidations keep most queries current, and the first connection after an outage
reads sessions, project details, the project catalogue and accounts again, with the
agents list, compilation capabilities and config a replaced daemon may answer
differently, and every query whose read failed. Only an open view reads. Lists
that only Puddle's own actions change (profiles, settings, accounts, repositories,
projects, scratchpad, layouts, config and compilation settings) are invalidated
through `lib/queries/window-invalidation.ts`, which also tells every other window
on the same origin over a BroadcastChannel, so they read the change at once. A query
opts in to a focus read only when nothing tells it of a change, such as an open
file or folder, the Git index and commit history, the machine-shared local sync
store, huddle definitions on disk, and the projects, repositories and accounts
another frontend or the CLI may change. `docs/acceptance/workspace/responsiveness.md` lists every opt-in with its
reason, and a unit test keeps that list and the code in step. Polled queries stretch
twelvefold (or stop, for the storage warning) as soon as the window loses focus. On
focus, or when a hidden tab becomes visible, each polled query whose focused interval
has run out reads at once and every other restarts its timer at the focused rate. A
window held offline because Puddle is stopped is left alone.

## Connection authority (protocol 18.0)

Extends SPEC §6.

History grant tokens (memory and history M12a, fork 93) are a separate audience. They open only `/agent-history/search` and `/agent-history/context`, read from `Authorization` alone, and never a lease, a WebSocket or an `/api` route. Connection tokens, remote lease tokens, browser credentials and agent signal nonces are refused there with the same fixed 401 as an unknown token, and the routes are outside `/api`, so `bearerAuth` and the profile access check never run for them.

Peer grant tokens (peer agents X10 and X11, fork 106) are a fifth audience. They open only `/agent-peer` and the paths under it, read from `Authorization` alone. Connection tokens, remote lease tokens, browser credentials, agent signal nonces and history grant tokens are refused there with the same fixed 401 as an unknown token, and a peer token gets the history routes' fixed 401. Under `/api` a peer token is an unknown bearer: the prompt answer and agent settings routes give it the ordinary 401, and `/agent-signal` refuses it as any unknown nonce. The connector forwards no `/agent-peer` path. The same-user ceiling (§2 Local security) applies in both forms: a chat that reads another runtime's route file acts with that runtime's grant, and a chat that opens host control is not limited by any grant.

## Host Shut down (fork 67)

Shut down stops every session, the daemon and remote access on a host after showing what is running. The design is `docs/roadmap/shutdown.md`. Closing a tab or window, Ctrl+C, `puddle kill` and `puddle refresh` do not change. The daemon half, the host helper, the frontend route and the dialog are built (§10 and §12 describe the browser's side).

The daemon serves it only over private host control, as `{t:'host-shutdown'}`, on a host-wide local/SSH channel. A profile-scoped or remote maintenance channel is answered `rejected`. There is no `/api` route, and the connector has none either.

- `review` lists each live runtime owner with its kind, title, status, whether it is working (an agent running or starting, or a terminal with a foreground agent hint), its huddle lifecycle and any blocker (`unavailable`, `unsaved`, `stop_pending`). It adds counts of daemon-owned work, the installer's supervisor marker and whether the connector socket answers. It inspects owners over their existing connections, at most four at once, and an owner that has not answered after 3 s is `unavailable`. It never starts a process. Its fingerprint covers the runtime inventory and each owner's stop impact, not turn status.
- `stop-sessions` takes the review's id and fingerprint, an attempt id and the exact working sessions the owner was shown. The daemon reviews again and answers `changed` on any difference. It then accepts one attempt, held in memory, and stops owners one at a time through the ordinary reviewed stop: huddles, then agents, then terminals. Each stop persists its intent before its single send and is never repeated. At dispatch it refuses, as `unconsented_work`, an agent that is now running or starting or a terminal that now runs an agent, unless its id was consented. It refuses a huddle the same way when a live agent it spawned is working without consent, because the huddle's Stop may stop that agent through its cleanup. A stopped agent or terminal gets the `killed` event. An owner found exited is `stopped` only after a stop request, otherwise `changed`. Owners with a blocker are left running. After acceptance the attempt's own authority carries the loop, so the requesting channel closing does not stop it.
- When every owner stopped, the daemon raises a launch fence: new launches answer 409 `host_shutting_down`. Launches already admitted settle first, and any owner they created is reported as `launched_during_shutdown` and the fence lifts. The fence has no timer. Abandon lifts it, and so does the attempt's channel closing, before or after `services-stopping`. A channel that closes after `services-stopping` while the daemon is still running also sends `host-stopping-cancelled`. A launch admitted after that is detached and adopted at the next start, like any daemon stop.
- `services-stopping`, only on the attempt's own channel, sends WS `host-stopping` to host-wide viewers. `abandon` lifts the fence and sends `host-stopping-cancelled`. Before `services-stopping` it is accepted from any host-wide channel. After it, only the attempt's own channel may abandon, because the services step may already be stopping the daemon. Remote leases receive neither.
- `exit-daemon` (shut down P4) is how a daemon no service manager supervises is stopped. It is accepted once, only on the attempt's own channel after `services-stopping`, while the fence is held and the daemon is not closing. The installer marker must be `nohup`, and `puddled.pid` and `runtime.json` must both name this daemon's own pid. Anything else answers `rejected`. The daemon replies first, then runs the same close as SIGTERM, so independent runtimes keep running. An accepted exit is never withdrawn by `abandon`, and no command sends it again.

Claude Code's own agent view supervisor is outside what Shut down stops. Chats Puddle launches start with agent view off (peer agents X53), so they should not start one. A supervisor an earlier launch already started is neither found nor ended.

Stopped sessions stay exited and are never resumed automatically. A stop request also restarts runtime discovery's backoff, so a clean owner exit is seen on the first 1 s retry and sequential stops each confirm within their 15 s window.

The services step runs outside the daemon, through the selected host helper (`host-update.mjs`), as `--start-daemon` does. It is offered for systemd and launchd hosts, and from P4 for hosts whose installer chose `nohup`. A `none` marker records no way to start the daemon again, so it is never offered there.

- `--inspect-shutdown --attempt <id>` is read-only. It takes the update coordinator and execution claims and the installation lock without waiting and releases them. It refuses with `busy` (a held coordinator claim or installer), `update_in_progress` (a held execution claim, a dispatched update that is not finished, or an update or recovery worker that has not ended), `removal_in_progress` (a removal or purge record), `unsupported_supervision` (a `none` marker, or no matching service manager), `service_unknown` (the daemon's service, matched to the PID in `runtime.json`, or the connector cannot be identified exactly, or on a `nohup` host `puddled.pid` and `runtime.json` do not name one daemon that still holds its controller claim) and `attempt_exists`. A staged or approved update that was never dispatched does not refuse. This is startup's criterion, not removal's stricter one. When the attempt's journal exists it reports the journal and probes the services instead, and never sends a stop.
- `--stop-services --attempt <id>` holds the same exclusion, repeats every check and records the attempt in `~/.puddle/shutdown/attempts/<id>.json` (mode 0600, at most 16 KiB) before anything is stopped: the kernel boot identity, the exact connector and daemon services and the actions `stop-connector`, `stop-daemon` and `restore-connector`. The connector actions are left out when no connector runs. It then names the attempt in `latest.json` and keeps the eight newest journals. Each stop is marked started in the journal before its one `systemctl --user stop` or `launchctl bootout`, and is never sent again, even after a lost reply. A stop that its own definition and service checks refuse before the command is recorded as `skipped`, so it never reads as a stop that was sent. The connector counts as stopped when its service is stopped and its socket no longer answers. The daemon counts as stopped when its service is stopped and its daemon-controller claim can be taken, which proves it drained and exited. Each proof is awaited for up to 15 s. If the connector is not proven stopped, the daemon is not stopped. When the helper ends with the daemon stop never sent and the connector proven stopped, it starts the connector again at once, with the same checks and journal as the restore below, because no explicit start will follow while the daemon runs. When a new attempt finds the connector stopped and the latest attempt, in the same boot, stopped it and never restored it, the new journal carries that connector and its restore. Nothing is disabled: both services stay installed and enabled.
- On a `nohup` host (P4) no command is run and no process is signalled. The first `--stop-services` records a journal with `daemon` null, the reviewed pid as `detached_pid` and one action, `stop-daemon`, marked started before the engine sends `exit-daemon`. A second call sends nothing. It waits up to 15 s for the daemon-controller claim to be free, read under the same exclusion, and only that proof marks `stop-daemon` finished. Otherwise the daemon is `unconfirmed` and the journal stays started. `--withdraw-exit --attempt <id>` records that the engine never sent that exit, because the first reply was lost or the daemon refused it: under the same exclusion, a detached journal whose `stop-daemon` is started and whose controller claim is still held marks it skipped, so observation reports the daemon as running. It sends nothing, and on any other journal it only observes. A connector there was started outside Puddle, through `puddle remote run` under the user's own supervisor, so it is reported from its socket and left running, with no stop or restore planned.
- The output is a private JSON line for the CLI, with the action states and the connector and daemon states. It never carries paths, PIDs or service definitions, and errors print one fixed line. Fork 74 adds the supervisor values `windows_task` and `windows_detached`, the action `stop-supervisor` and a bound of four actions, for a native Windows home. The daemon's own review is unchanged and still reports a Windows home's supervisor as `unknown`, because CLIs from fork 67 parse it strictly. The frontend's `daemon_stop` gains `windows` and its review an optional `windows_start` (`sign_in` or `launch`).
- On a native Windows home (fork 74) the helper's verbs take the same update claims with `bin\.install-lock`, read the selected release through its junction and accept only the `task` and `detached` markers. `--inspect-shutdown` asks the resident supervisor `daemon` once and requires a proven contract 2 answer that is neither stopping nor contained, with its creation time, a running daemon whose pid and creation time match `daemon-process.json`, and a host pipe answering with the home's proof. A connector the supervisor runs is stopped. One another process serves is reported `running` and left alone, and with nothing serving the remote pipe it is `absent`. Any other answer refuses with `unsupported_supervision` or `service_unknown`. Inspection lists the actions a stop would plan, with no journal. `--stop-services` reviews again under the same exclusion and writes a format 2 journal (the marker, the supervisor's and the daemon's pid and creation time, and whether the connector is supervised) before anything is sent. `stop-connector`, `stop-daemon` and the supervisor's own `shutdown` (the action `stop-supervisor`) are each recorded as started, then sent once to the same reviewed supervisor. Proof is the supervisor's stopped state and an absent remote pipe for the connector, its stopped daemon with an absent host pipe and a free daemon-controller claim for the daemon, and both pipes absent with the reviewed supervisor gone from the process table for the supervisor itself. `accepted` is never read as a graceful exit. A lost reply is observed for 15 s (60 s for the supervisor) and never sent again. A survivor stops the sequence, and a supervisor that does not exit leaves `stop-supervisor` started with the daemon reported stopped. A supervisor that cannot be asked before that send (it no longer answers as reviewed, or the host state changed) leaves `stop-supervisor` planned, never skipped. A stop proven by observation stays proven when the journal's own recheck before it records `finished` fails (a transient selector or update ledger read): the daemon or connector reads as stopped, its action stays started, and nothing further is sent, so `stop-supervisor` stays planned. A supervisor exit proven when that recheck fails is reported as a finished `stop-supervisor`, while its journal action stays started. Observation of a recorded attempt writes nothing, but under the exclusion it reports `stop-supervisor` finished when the reviewed supervisor is proven gone with both pipes absent: a started one always, a planned one only when the daemon is proven stopped too. The result has no supervisor field, so `stop-supervisor` in any state but `finished` means the supervisor is not proven gone and the stop is incomplete. Nothing is killed. `--withdraw-exit` only observes there, and the connector has no restore: the supervisor starts it again from its marker when it next starts. While the supervisor stays resident after a finished `stop-connector`, Start Puddle sends only `start-daemon`, so remote access stays off until the supervisor next starts.
- The CLI (P5b) answers `daemon_stop: windows` only for a local transport to a Windows host, a daemon of fork 67 or later, a selected release of fork 74 or later (its `FORK_CAPABILITIES.json` beside `HOST_CAPABILITIES.json`, read through `releasePeerProtocol`), and a `task` or `detached` marker read with the Windows rules from this machine's home, never through the transport. Every other Windows case answers `unsupported`. Over SSH the frontend reads the daemon's `GET /api/host` platform before the marker, once the tunnel exists, and a `win32` host is never offered a stop or sent a POSIX read. A failed platform read answers `unsupported` with no marker read, and is asked again at the next read. The helper's verbs run as argv to the selected release's `node.exe`, hidden and with no shell, with the same timeouts and 4096-byte output bound as on other hosts, and never below fork 74. The review carries `windows_start` from the helper's `windows_task` (`sign_in`) or `windows_detached` (`launch`). A helper that refuses, cannot be read or reads no Windows marker turns the review's `daemon_stop` into `unsupported`. The Remote access step shows only when the helper planned `stop-connector`. A daemon proven stopped whose `stop-supervisor` did not finish ends `incomplete` with the daemon in `stopped` and nothing more in `not_stopped`, because the progress items have no supervisor. That frontend then counts the daemon as stopped, and sends no `abandon`. A daemon not proven stopped sends `abandon` once, as on other hosts. A lost helper is observed through `--inspect-shutdown`, never stopped again. Start Puddle reaches `--start-daemon` through the ordinary launch, which starts the supervisor once and refuses while a supervisor still answers `stopping`. A connector the helper reads as `running` but planned no `stop-connector` for, because another process serves the remote pipe, reaches the review as `running` with `connector_kept: true` (fork 75), so the dialog shows no step for it and says it keeps running.
- The web (P5c) offers the `windows` kind from a daemon of fork 74 or later. §12 describes its wording.

The next explicit start (`--start-daemon`) starts the connector the latest shut down stopped, once, after the daemon's start command and inside the same exclusion. It skips the restore and records it as `skipped` when the kernel boot identity changed or is unknown (boot or login started the enabled connector), when the connector already runs, or when its definition changed. A restore whose reply was lost is not tried again. A failed restore never fails the start. An unreadable `latest.json` or attempt journal is read as nothing to restore. `--start-daemon` now prints `{connector_restore}`: `none`, `restored`, `not_needed` or `failed`. The CLI reads at most 1 KiB of it and ignores anything it cannot parse. Launch, upgrade, `puddle install daemon` and Start log `restored` as remote access started again, and `failed` as a warning that remote access may still be stopped until the next boot or login. The frontend a start launched also reports `restored` or `failed` on `/frontend/status` as `connector_restore`, until its next accepted shut down.

On a `nohup` host `--start-daemon` asks no service manager. Under the same update, installer and controller exclusion and the same startup checks, it releases the controller claim once and starts `bin/current/puddled` detached, as `install.sh` does: its own session, no inherited descriptor and output appended to `logs/puddled.out.log`. It refuses first when `puddled.pid` and `runtime.json` name the same pid and that process still exists (read from `/proc` on Linux, and counted as existing elsewhere), since such a daemon may still be starting. After the start it keeps the update and installer exclusion, for at most 60 s, until `runtime.json` names the new pid and the controller claim is held, so a second start cannot race a daemon that is still booting. Only then does it write the new pid to `puddled.pid` (mode 0600) and print `{connector_restore: 'none'}`. A daemon that exits first, or does not take control in time, fails the start with no pid written and is never signalled. It never starts a second daemon beside one that holds the claim. Before P4 a Start on such a host failed in the service inspection.

The frontend runs the whole action through `/frontend/shutdown`, beside `/frontend/updates`, behind the same exact Host and Origin check and browser authority. The engine is `cli/src/lib/host/shutdown/`. It is not a close path: nothing else calls it, and closing the frontend still leaves Puddle running.

- `GET /frontend/shutdown` answers the daemon's review with `daemon_stop`. It also runs the helper's read-only `--inspect-shutdown` with a throwaway attempt id, so an update, a removal or a held installer shows as `refused` before anything is confirmed, and the connector shows as stopped when the helper sees it so. At most two reviews run at once.
- `POST` with `{review_id, fingerprint, attempt_id, consented}` first repeats the helper's check. A refusal answers 409 `shutdown_refused`, and its reason is then readable at `GET ?attempt=<id>`. The engine then opens its own private host-control channel and sends `stop-sessions`. It answers 202 `{attempt_id}` only once the daemon accepted. Until then the browser's request and the frontend's own host connection own the channel: a closed browser closes it, and so does that connection dropping or being replaced, and nothing is stopped. Every read and mutation requires that connection ready and unchanged since the request began, and answers 503 `shutdown_unavailable` otherwise. Only one mutation runs at a time (409 `shutdown_busy`).
- After acceptance the engine reads the attempt's status once a second for five minutes, then every 30 s, on that same channel. When every session stopped it sends `services-stopping`, then runs `--stop-services` once. On an SSH-attached host it suspends the attached daemon and stops it through its own SSH command instead. On a `nohup` host it runs `--stop-services` to record the stop, sends `exit-daemon` once on the attempt's channel, then runs `--stop-services` again only to prove the exit. A lost first reply sends no exit. After its observation the daemon is reported as left running with `changed`, unless the helper had refused first, which keeps the refusal's reason. A refused exit ends the attempt as `changed` too, with nothing proved or resent. In both cases the engine runs `--withdraw-exit` once, so the journal never shows a stop that was not sent. A lost exit reply is still followed by the proof, since the daemon may have accepted before closing. Its steps never include Remote access. The channel stays open until the services step has ended, because its closing lifts the daemon's launch fence. A rejected `services-stopping` ends the attempt with nothing more run, and so does a channel lost with its reply, since the daemon then lifted its fence. The helper is given six minutes, more than its own bounded commands and proofs take. Over SSH a timeout ends only the local client, so a lost helper reply is observed with `--inspect-shutdown`, at most six times 10 s apart until its journal has settled, and never followed by another stop. A helper refused before it runs any command, because the selected release cannot be read or has no Shut down verbs, recorded nothing: the daemon is reported left running with `changed`, with no observation and no withdrawal. When the daemon is not proven stopped, the engine sends `abandon` once on that channel. If the connector it stopped is then still stopped with its restore planned, the progress carries `connector_restore: 'pending'`: nothing starts it again while the daemon runs, so remote access stays off until Puddle is next started after a shut down, or the host restarts.
- `GET ?attempt=<id>` answers the progress from memory and reaches no host. It is 404 `shutdown_unknown` for an attempt this frontend never started, and 503 `shutdown_unavailable` without detail when the daemon was lost mid-attempt, since what stopped is then unknown. The engine keeps its last eight attempts.
- `POST {abandon}` withdraws an earlier attempt. It answers 409 `shutdown_services_started` when this frontend saw that attempt's services step begin. Any other rejection, for example an attempt the daemon no longer knows after a restart, is 409 `shutdown_changed`.
- `/frontend/status` gains `daemon_stop` (`service` for systemd and launchd, `attached` for an SSH-attached daemon, `detached` for a `nohup` marker, `unsupported` for any other host or a daemon older than fork 67) and `stopped_on_request`. Once the daemon is proven stopped the frontend pauses its own host-control client, so it opens no channel. `?probe=1` makes one connection attempt when stopped, and a ready connection resumes the client and clears `stopped_on_request`. Fork 75 adds an optional `supervisor_left: true`, set beside `stopped_on_request` when this frontend's last Shut down proved a Windows daemon stopped but not the exit of the home's supervisor, and cleared with it. The status object is not strict, so an older page drops the field. The supervisor marker behind `daemon_stop` is read once per host connection, when it becomes ready, and a failed read is not kept. On SSH, while `stopped_on_request` is set or the attached daemon is suspended, a reconnected forward is ready once its local listener accepts: it never probes or restarts a daemon stopped on purpose. A probe or restart that throws counts as a forward that is not ready.
- Errors carry only the route's own code. Helper and SSH output never reach the browser. The Vite development gateway does not offer the route.

The browser (`web/src/features/host-shutdown/`) reads `/frontend/status` once and again only after its socket reconnects, never on a timer. The dialog makes one `GET /frontend/shutdown` per opening, with no cache and no retry, and reads `?attempt=<id>` once a second only while it shows an attempt that has not ended. Mutations are never retried or queued for a reconnect. The socket's `host-stopping` and `host-stopping-cancelled` notices reach the stopped store through `wsManager.onHostStopping`. A window that dropped after the notice, or whose drop outlasted the banner's grace, makes one status read of its own frontend: `stopped_on_request`, or a notice with upstream not ready, means stopped, and `supervisor_left` from that same read marks a Windows supervisor that did not exit, so every window and every reload knows it, not only the one whose dialog followed the attempt. A ready upstream forgets the notice. A stopped window calls `wsManager.suspend()` and holds React Query offline, so it makes no request at all until Start or the visible probe (§10).

## Protocol versioning and compatibility

Extends SPEC §6.

**Fork protocol counter** (fork 121, 2027-01-01, `docs/roadmap/fork-protocol-counter.md`). The application minor means official features only. It equals the highest official minor merged, 28.46 today, and a merge takes official's minors unchanged. Fork features follow a separate monotonic counter, `FORK_PROTOCOL_VERSION` in `packages/shared/src/fork/protocol.ts`, 121 today. Fork n is what application 28.n meant for n from 47 to 120, so every fork number in this document names the feature it named before. Fork numbers 1 to 46 are never used.

- Wire. `GET /api/version` and the host control `inspection` and `authority` replies report `protocol: { major, minor, fork }` through `daemonVersionResponse`. `fork` is optional in `versionResponseSchema`, a non-negative safe integer, and the protocol object is not strict, so official and older readers strip it. The connector relays it unchanged. The `PROTOCOL` file, the `puddled --version` and connector `--version` lines, stage receipts, update approval, identity checks and the `frontend` of host update commands stay application only.
- Reading a peer. Every reader that feeds a gate normalises the reply once, where it parses it, with `readPeerVersion`: the one fetcher of the web `['version']` query (`fetchDaemonVersion`), `DaemonClient.version()`, the `peer` of host control, and the remote app and host update reads. Identity checks, the connector relay and host inspection read it raw. Fork gates call `supportsForkFeature(peer, { fork: n })`, which needs the client's application major and `peer.fork >= n`. Official gates keep `supportsApplicationFeature`, which refuses an official floor at 28.37 or above to a peer object with no `fork` key, since no reader normalised it. That hides a feature and never claims one.
- Legacy reading (`packages/shared/src/fork/legacy.ts`). A peer that reports no fork counter is read by its release version. Another major reads as reported with fork 0. A 0.5.x release at 28.38 or above is a pre-merge fork build, read as official 36 with fork equal to its reported minor, since official 0.5.x never passed 28.37. So is a release from 0.5.0 to 0.5.11 at 28.37, since official first reported 28.37 in the 0.5.12 tree. At major 28, minor 119 reads as official 36 with fork 0 and minor 120 as official 46 with fork 0: these are the merged test builds from before the counter. Anything else, official builds old and future, reads as reported with fork 0. Each merged rule goes once official reaches its number, which a test enforces.
- Release metadata. Offline gates (Windows Shut down, the selected helper's Shut down verbs and the purge history count) read the selected release's `HOST_CAPABILITIES.json` and the `FORK_CAPABILITIES.json` beside it through `releasePeerProtocol` (`packages/shared/src/fork/release.ts`). Its optional `protocol.fork` is the counter. A release without the file, or a file without the field, is read by the legacy rule. A file that cannot be read, or that names another release, reads as fork 0. The Windows supervisor asks its own daemon to stop as `SELF_PROTOCOL`.
- Display. The desktop About panel reads `Protocol 28.46, fork 121`, and `puddle --version` adds `, fork 121` to the CLI's own row and to an installed daemon's row when its release states the counter (`docs/spec/clients/bootstrap.md`, `docs/spec/clients/cli.md`). A release that states none shows none. Nothing reads these lines back.
- Compatibility. Nothing orders builds by application minor, so the minor's drop from 120 to 46 offers no update in either direction. An official client reads 28.46 and asks for no fork route. This build reads an official daemon as fork 0 and asks it for no fork feature. A pre-merge daemon still reports one number to an official client at 28.37 or above, which may then ask it for official features it lacks. Only updating that host fixes it.
