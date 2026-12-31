# The puddle communication protocol

Private interactive provider launches can opt into detached forks with `detached_forks: 1`.
A supporting owner can attach `forked_agent_session_ref` to a retained lifecycle
observation for the still-bound parent. The terminal segment and placement stay
with that parent. The controller materialises the saved child in the source
worktree and guards its independent launch by source owner and child identity.
With `detached_fresh_chats: 1` a supporting owner can instead report a
`fresh_agent_session_ref`. The controller creates a root conversation, validates the
exact originating placement and opens the fresh tab with the existing clear event.
The fork and fresh refs are mutually exclusive. Older launches retain their negotiated behavior.

Private agent/terminal runtime protocol **1.4** joins upstream's runtime 1.3 and the fork's
runtime 1.3 (2026-12-30, `docs/roadmap/upstream-merge.md` 2.4). Upstream's 1.3 added the
optional `provider.command_args` of application 28.37. The fork's 1.3 added the Windows
`challenge`, `proven` and shutdown messages. A 1.4 owner has both. A fork owner at 1.3 has no
`command_args`, so the daemon refuses custom command flags for it with 409
`command_flags_unsupported` before dispatch, and leaves out the built-in Codex default
(`--disable tui_workspace`, sent when the profile stores no Codex default) instead of refusing.
A profile default or account flag stored for Codex that sets a permission option a remote
resume refuses is refused on PUT with 400, and so is an option Puddle manages for Antigravity.
No application, database or remote-framing version changes beyond 28.37 and migration 053.

Application **28.120** joins upstream 0.6.4 (2026-12-31, `docs/roadmap/upstream-merge.md`
step 3). It brings upstream's 28.38 to 28.46, listed below at their own numbers, and adds two
things of its own. First, `fork_columns=1` beside upstream's `?overview=list` or `?overview=open`
(28.43) adds `fork` to the overview: one object per row, in row order, holding the session fields
upstream's overview leaves out and the fork's views read (`agent_session_ref`, `agent_model`,
`agent_effort`, `peer_control`, `peer`, `limit_reached_at`, `pending_prompt`,
`account_switching`). A field a session lacks is absent from its object, so null keeps its
meaning. Upstream's columns stay exactly upstream's, and the fork-only fields never appear among
them, so an upstream client reads the reply unchanged. A host without 28.120 ignores the query,
and a client then sees the sessions as upstream's expansion makes them. Second, a peer at 28.119
is a build of the first merge, which holds upstream's 28.37 and none of 28.38 to 28.46, so
`supportsApplicationFeature` refuses it those floors (`fork/application-gap.ts`). No runtime,
database or remote-framing version changes beyond upstream's migrations 054 to 056.

Application **28.119** also moves the fork's own minors above upstream's (2026-12-30,
`docs/roadmap/upstream-merge.md` 2.1 to 2.3). Upstream's 28.37 to 28.46 keep upstream's
meaning. The fork's 28.37 to 28.109 became 28.47 to 28.119 in their old order, and every entry,
feature floor and test in this tree was rewritten in place, so each number below is the new
one. No wire shape changes. A fork build from before the move reported the old number, ten
lower. `supportsApplicationFeature` gains one rule from `fork/application-gap.ts`: for major 28
a peer at 28.47 to 28.118 is a pre-merge fork build, so it never counts as holding a floor from
28.37 to 28.46. A peer at 28.37 to 28.46, or at 28.119 or later, compares as before, and so does
every fork floor. Until the upstream merges bring 28.37 to 28.46, no feature floor in this tree
uses them. No runtime, database or remote-framing version changes.

Unversioned, on runtime 1.2: an owner that detects usage limits sets `limit_events: 1`
in its agent state and reports one current condition as the optional `limit` field of
its state, `{id, segment_id, observed_at, source}` with `source` one of `screen`,
`status_row` or `hook`, or null when it knows of no limit. It announces each change with
a `limit-state` event that is not journaled, like `attention-state`. A source this
parser does not know reads as `screen`, which never drives an automatic switch. An older
daemon strips the field and ignores the event, and a newer daemon reads an owner that
omits the field as reporting no limit. No runtime protocol bump, following the
detached forks entry above.

Unversioned, on 28.59 and runtime 1.2: the hook signal endpoint (`POST /agent-signal`,
served by each runtime owner and by the daemon) accepts a fourth union member,
`agentPromptSignalSchema`, sent by Claude Code's prompt hooks (chat mode C21). It is one
flat object with `event` set to `prompt_open`, `prompt_close` or `prompt_notice`, the
`agent_session_ref`, and optional `tool_name`, `input_sha256`, `input_bytes`, `reason`,
`preview_tool`, `preview_command`, `preview_paths`, `preview_paths_rest`, `preview_bytes`,
`preview_target`, `preview_keys`, `fingerprint` and `subagent`. `subagent` is only ever
`true` and marks a subagent's own call, sent with the call's identity and no preview or
fingerprint. It was added before 28.59 was released and needs no bump either: the helper
that sends it is pinned with the owner that reads it, an owner never makes such an open
answerable, and the daemon's own endpoint does not keep prompts. Every preview field is a bounded
string, at most 2 KiB together (`AGENT_PROMPT_LIMITS`). An owner from C21 accepts it with
204 and changes nothing (C22 below adds prompt state). An older owner answers 400, the
daemon's own endpoint answers 404, and the helper ignores both. No member of the union
changes, and no runtime or application version changes.

Unversioned, on 28.59 and runtime 1.2 (chat mode C22): an owner whose launch installed
prompt hooks sets `prompt_events: 1` in its agent state and reports the one permission
prompt it believes is open as the optional `prompt` field of its state,
`runtimePromptSchema`: `{id, segment_id, opened_at, kind, tool_name?, input_sha256?,
input_bytes?, preview, fingerprint?}`, or null when none is open. `kind` is `permission` or
`notice`, and a kind this parser does not know reads as `notice`. `preview` holds the
signal's `preview_*` strings without the prefix, within the same 2 KiB bound. It announces
each change with a `prompt-state` event that is not journaled, like `limit-state`, and
never writes the field to its state file. Without `prompt_events` prompts are unknown, not
absent. An older daemon strips the field and ignores the event, and a newer daemon reads an
owner that omits them as one that cannot report prompts. No runtime protocol bump,
following the limit entry above.

Unversioned, on 28.61 and runtime 1.2 (chat mode C24): an owner that can answer prompts
also sets `prompt_answers: 1` in its agent state. Only then does the daemon send the request
`answer-prompt` with `placement`, `prompt_id` and `choice` (`approve` or `deny`). The owner
replies `prompt-answer` with the same `prompt_id` and an `outcome`: `sent`, `prompt_changed`,
`prompt_not_on_screen`, `prompt_unchecked` or `uncertain`. An outcome this parser does not
know reads as `uncertain`. The owner checks the prompt id and its own screen in its serial
queue and types the dialog's digit only on a match. It never answers the same prompt twice.
An older owner closes the connection on an unknown request, which is why the daemon checks
the flag first. An older daemon strips the flag. No runtime protocol bump, following the
prompt entry above.

Unversioned, on 28.50: `POST /api/sessions`, `POST /api/sessions/:id/resume`,
`POST /api/sessions/:id/runtime/restart` and `POST /api/sessions/:id/migrate` can
answer 409 `retention_unconfirmed` for an agent session when the daemon cannot
confirm the transcript retention floor in the launching account's settings. Nothing
changes: no worktree or placement is created, a restarted session keeps its running
owner, and a migrating session keeps running on its source account. No request or reply
schema changes. An older daemon launches without the check.

Unversioned, on 28.50: `POST /api/profiles/:id/shared-config/apply` can answer
400 `invalid_shared_config` when the shared folder holds a settings overlay the
daemon refuses. No request or reply schema changes. The error body is the usual
`{error: {code, message}}`, and the message names the key, never its value. An
older daemon applies without the check.

Unversioned, on 28.94 (memory and history M16a): the 409 `account_logged_out` of
`POST /api/sessions`, `POST /api/sessions/:id/resume`, `POST /api/sessions/:id/runtime/restart`,
`POST /api/sessions/:id/migrate` and `POST /api/sessions/:id/handoff` gains
`details: { login }`, `unanswered` when the sign-in check did not answer and `logged_out`
when the agent answered that the account is logged out. The code, status and message are
unchanged, and `errorResponseSchema` already allows any `details`. No client reads the
detail before the continue feature, which comes later. No application, runtime or database
version changes.

Application **28.119** (chat mode, finding R4) adds the transcript entry kind `recap`,
`{...common, kind: 'recap', text, cut}`, in `api/agents/transcript.ts`. `text` is 1 to 1024
characters, cut to the notice bound, and `cut` says the agent's text was longer. The Claude
projection gives it for the `system` record of subtype `away_summary` that Claude Code 2.1.303
writes when a conversation is taken up again after a pause, when its `content` is a string that
is not blank. Additive: an older browser's `transcriptEntrySchema` reads an entry kind it does not
know as `unknown`, as it read this record before, and no other peer parses transcript entries.
The tail reads a recap as `other`, as it read the `unknown` row, so `transcriptTailKindSchema`
is unchanged. No migration and no runtime protocol change.

Application **28.118** (peer agents X22) adds a move's note for the owner. Additive: local/SSH
`GET /api/sessions/:id/peer/move/:move_id/note` answers `peerMoveNoteResponseSchema` in
`api/peers/move.ts`, `{ move_id, note }`, for a move of that chat, and 404 `move_not_found` for any
other move. The web reads it only when the owner opens the note under the move's `peer_move`
marker. The note stays out of every event and marker, so the transcript page's fixed event budget
is unchanged. Profile access has no rule for it, so a remote lease gets its default deny. No
existing shape changes. An older daemon answers 404 for the route. `PEER_MOVE_NOTE_FEATURE` names
the floor. No migration and no runtime protocol change.

Application **28.116** (peer agents X17) adds the owner's hand back of a chat another chat
started. Additive: local/SSH `POST /api/sessions/:id/peer/hand-back`, with no body, answers
the `Session` (`peerHandBackResponseSchema` in `api/peers/takeover.ts`). It clears the chat's
takeover, and a chat not taken over changes nothing. It answers 404 for an unknown chat and
409 `peer_no_caller` (`PEER_HAND_BACK_REFUSAL`) when no other chat started it. Profile access
has no rule for it, so a remote lease gets its default deny. No existing shape changes. The
optional `peer.owner_took_over` of a `Session` (28.108) is now set by the owner's free input to
the chat or his Resume, and cleared by hand back. The daemon writes two new event types,
`peer_taken_over` ({by: input | resume} with `caller_id` or `chat_id`) and `peer_returned`
(the same ids), on the chat and on its caller. Event types are free strings, and no client
parses these two. An older daemon answers 404 for the route. `PEER_HAND_BACK_FEATURE` names
the floor. No migration and no runtime protocol change.

Application **28.117** (peer agents X16) adds the move of a chat. Additive: `POST /agent-peer/move`
(`peerMoveRequestSchema` in `api/peers/move.ts`) schedules one move of the calling chat and answers
`peerMoveResponseSchema`. `GET /agent-peer/requests/:id` gains the observe kind `move`, and the peer route
refusals gain `same_chat`, `move_pending` and `stop_source_unsupported`. Local/SSH
`POST /api/sessions/:id/peer/move/cancel` (`peerMoveCancelRequestSchema`, `peerMoveCancelResponseSchema`)
lets the owner cancel a pending move. No existing shape changes. Only the pinned peer helper sends
the move, and it already did: older daemons answered it 404. A strict client that parses observe
replies or route errors meets the new kind and codes only from a daemon that schedules moves.
The daemon writes `peer_move_scheduled` and `peer_move_done` events, and the transcript page query
takes `peers=2`, which adds the marker kind `peer_move` (`transcriptEventSchema`) to the `peers=1`
markers. A client of 28.108 to 28.116 asks with `peers=1` and never meets the kind, and a daemon before
28.117 refuses `peers=2`, so a client asks for it only from 28.117.
`PEER_MOVE_FEATURE` names the floor. Migration 067 adds `peer_moves`. No runtime protocol change.

Application **28.115** (peer agents X47) adds a reason for a headless permission refusal.
Additive: `PEER_ASK_REASONS` in `api/peers/asks.ts` gains `permission_needed`, before `other`, so
`peerAskReasonSchema` takes it on the optional `reason` of a peer ask record and in the
`peer_ask_settled` event. The daemon gives it to a failed ask whose retained result ends with
Claude Code's headless text "Claude requires tool permission; use interactive mode or configure
the account permissions", through the Claude Code adapter's `turnFailureReasons`. The text is
unchanged, so an owner pinned before this release still writes it and gets the new reason. Only
the daemon parses a reason with this schema. The helper parses no schema: helpers 1 and 2 print
`reason: permission_needed`, and helpers 3 and 4 print it with their line for a reason they do
not know. The web and the CLI read no reason. A daemon older than 28.115 reads a stored
`permission_needed` as `other`, as it reads any unknown stored reason.
`PEER_PERMISSION_NEEDED_FEATURE` names the floor. No migration and no runtime protocol change.

Unversioned, on 28.115 (peer agents X47): `PEER_HELPER_VERSION` becomes 5, so
`RUNTIME_AGENT_CAPABILITIES.json` writes `peerHelper: 5` and a new runtime pins helper 5. It
differs from helper 4 only in one fixed action line for the reason `permission_needed`, never under
`--json`. Its requests and exit codes are unchanged. `PEER_SERVED_HELPERS` becomes
`[1, 2, 3, 4, 5]`, so the probe lists helpers 1 to 5, and a chat that pinned an older helper keeps
working.

Application **28.114** (peer agents X46) adds a child that holds an unsent prompt. Additive:
`PEER_ROUTE_ERRORS` in `api/peers/read.ts` gains `peer_prompt_unsent`, a 409 that
`POST /agent-peer/chats/:id/asks` answers when the chat's latest sent ask on its current
runtime failed with reason `not_acknowledged` and that runtime still publishes
`control_ready: false` with agent status `waiting_input` (no native turn running). Nothing is
written for that ask. `peerChatSchema` gains an optional
`unsent_prompt: true`, sent only in that state and left out otherwise. It reaches
`GET /agent-peer/chats/:id`, `GET /agent-peer/chats` and the owner's
`GET /api/sessions/:id/peers`, which share that schema. The web parses none of these with a
schema. Helpers 1 to 3 print the refusal as `error peer_prompt_unsent: ...` with exit 5, as any
other refusal, and print the new key as one `unsent_prompt: true` line. A client older than
28.114 that parses the refusal with a closed code list sees an unknown code.
`PEER_PROMPT_UNSENT_FEATURE` names the floor. No migration and no runtime protocol change: the
state is read from the existing `peer_turns` rows and the control state owners already publish.

Unversioned, on 28.114 (peer agents X46): `PEER_HELPER_VERSION` becomes 4, so
`RUNTIME_AGENT_CAPABILITIES.json` writes `peerHelper: 4` and a new runtime pins helper 4. It
differs from helper 3 only in its fixed `not_acknowledged` action line and in one fixed action
line after a `peer_prompt_unsent` refusal, never under `--json`. Its requests and exit codes are
unchanged. `PEER_SERVED_HELPERS` becomes `[1, 2, 3, 4]`, so the probe lists helpers 1 to 4, and
a chat that pinned an older helper keeps working.

Application **28.113** (peer agents X4) adds Codex model and effort. Additive: `AGENT_EFFORTS`
in `api/agents/launch-options.ts` gains `ultra` and `persistent` after the earlier five, so
`agentEffortSchema` takes them wherever an effort travels: `POST /api/sessions`, `GET` and
`PUT /api/sessions/:id/agent-settings`, `Session.agent_effort`, a catalogue's `efforts`,
puddlang and huddle spawn options, the peer start, set and read shapes and the runtime provider
launch. `GET /api/agents` now carries a Codex `launch_options` with per-model `efforts`. Only
Codex lists the two levels: Claude Code and Antigravity keep their five, so the per-adapter check
of 28.104 refuses them there and no stored value of another agent changes. A failed peer ask's
`error`, a code that was `turn_failed` or `limited`, may now also be `effort_unsupported` or
`model_refused`, two codes already in `PEER_ROUTE_ERRORS`, when the Codex adapter recognises the
provider's refusal. Such an ask carries no `reason`, as a `limited` one carries none, since the
code says what to do. The text never crosses the wire. Who parses the new levels with a strict
enum: a frontend older than 28.113 parses `GET` and `PUT /api/sessions/:id/agent-settings` with
its own `agentSettingsSchema`, so that read fails for every Codex chat, whatever it holds. The
Codex catalogue it now receives lists `ultra` and `persistent`, and `gpt-6.3-astra` lists seven
levels, more than the older five-item limit. Before 28.113 the same read answered
`agent_unsupported` without a catalogue, so such a frontend showed no Codex picker either way,
and the failed read has no error view. A client older than 28.113 that reads a Codex session
holding `ultra` or `persistent` fails that read too, and only a Codex chat can hold them. The
web reads `GET /api/agents` without a schema, so that read is unaffected. A runtime owner from a
release that does not list `codex` in `launchOptionAgents` never receives a Codex choice, because
X3's check refuses it before intent, and Claude Code and Antigravity never send either level.
`CODEX_EFFORTS_FEATURE` names the floor. No migration and no runtime protocol change: the
`agent_effort` column is free text, and an older daemon reads an unknown stored level as none.

Application **28.112** (peer agents X38) adds the reason of a failed peer ask. Additive:
`peerAskRecordSchema` in `api/peers/asks.ts` gains an optional nullable `reason`, one code of
the closed `PEER_ASK_REASONS` (`peerAskReasonSchema`): `prompt_replaced`, `input_interrupted`,
`not_acknowledged`, `agent_ended`, `conversation_changed`, `control_lost`, `no_reply`,
`reply_too_large`, `capacity`, `not_ready`, `agent_failed`, `cancelled` and `other`. A daemon
of 28.112 sends it only when there is one: on a `failed` ask, and on one `interrupted` by
something other than human input. Every other record leaves it out. The `peer_ask_settled`
event gains the same code as `reason` when there is one. Only the daemon builds these records
and the web reads neither. Helpers 1 and 2 print any scalar key they do not know, so they add
one `reason: <code>` line to a failed or interrupted ask and nothing to any other. A reader of
28.112 treats an absent `reason` on a failed or interrupted ask as unknown. `PEER_ASK_REASONS_FEATURE` names the floor. The database
gains migration 066 (`peer_turns.reason`). No runtime protocol change: the reason is read from
end texts older pinned owners already send, which never change.

Unversioned, on 28.112 (peer agents X39): `PEER_HELPER_VERSION` becomes 3, so
`RUNTIME_AGENT_CAPABILITIES.json` writes `peerHelper: 3` and a new runtime pins helper 3. It
differs from helper 2 only in printing one fixed action line after a settled ask that did not
complete and carries a `reason`, never under `--json`. Its requests and exit codes are
unchanged. `PEER_SERVED_HELPERS` becomes `[1, 2, 3]`, so the probe lists helpers 1, 2 and 3,
and a chat that pinned helper 1 or 2 keeps working. No request or reply schema changes and no
application, runtime or database version changes.

Application **28.111** (peer agents X15) adds relay and report. Additive: two rows join the
local agent peer route table. `POST /agent-peer/relays`, caller scope, takes
`peerRelayRequestSchema` in `api/peers/relay.ts` (`request_id`, `ask_id`, `chat_id`,
`instruction`, optional `deadline_seconds`) and answers 202 `peerAskRecordSchema`, the new
ask, as an ask does. `POST /agent-peer/report`, both scopes, takes `peerReportRequestSchema`
in `api/peers/report.ts` (`request_id`, `text`) and answers `peerReportResponseSchema`
(`chat_id`, `reported: true`, `report_bytes`, `reported_at`). Both bodies are exactly what
helper 1 already sends. `peerChatStatusResponseSchema` moves to `api/peers/report.ts` and gains
an optional `report`, the chat's last report. Only the helper reads it, and it prints any
key. `peerObserveResponseSchema` gains the kind `report`. Three codes join
`PEER_ROUTE_ERROR_CODES`: `reply_too_large` (413), `reply_unavailable` (409) and
`report_too_large` (413). A report from a chat no peer started is 403 `not_permitted` with
its own message, `PEER_REPORT_NOT_PERMITTED`, in the same error body. The probe now lists helpers 1 and 2 (`PEER_SERVED_HELPERS`).
`PEER_RELAY_FEATURE` names the floor. No runtime or database version changes.

Unversioned, on 28.111 (peer agents X15): `PEER_HELPER_VERSION` becomes 2, so
`RUNTIME_AGENT_CAPABILITIES.json` writes `peerHelper: 2` and a new runtime pins helper 2. It
differs from helper 1 only in sending `report` from `caller` scope, which helper 1 refuses
before sending. A daemon serves both, so a chat that pinned helper 1 keeps working, and
reports from caller scope after a restart.

Application **28.110** (peer agents X14) adds set and stop. Additive: three rows join the
local agent peer route table, all caller scope, with strict bodies from `api/peers/control.ts`.
`PUT /agent-peer/chats/:id/settings` takes `peerSetRequestSchema` (`request_id`, optional
`model`, `effort` and `effort_optional`, `apply` of `now` or `next`, default `now`) and
answers `peerSetResponseSchema` (`chat_id`, the stored `model` and `effort`, `applied` of
`restarted` or `next_launch`, and a nullable `reason` from `PEER_SET_DEFERRALS`).
`POST /agent-peer/chats/:id/stop` and `POST /agent-peer/chats/stop` take
`peerStopRequestSchema` (`{request_id}`) and answer `peerStopResponseSchema`, `{chats}` of
`{chat_id, outcome}` with `outcome` from `PEER_STOP_OUTCOMES` (`stopped`, `stop_sent`,
`not_stopped`). `peerObserveResponseSchema` gains the kinds `set` and `stop`. The local/SSH
owner route `POST /api/sessions/:id/peers/stop` takes no body and answers
`sessionPeersStopResponseSchema`, the same shape. No new error code: every refusal is one
`PEER_ROUTE_ERRORS` already names. Helper 1 already sends these bodies. `PEER_CONTROL_FEATURE`
names the floor. No runtime or database version changes.

Application **28.109** (peer agents X13) adds exact asks. Additive: six rows join the local
agent peer route table, all caller scope. `POST /agent-peer/chats/:id/asks` takes the strict
`peerAskRequestSchema` (`request_id`, `prompt`, optional `deadline_seconds` of 60 or more)
and answers 202 `peerAskRecordSchema`. `GET /agent-peer/asks/:id` answers the record, with
the reply only when completed, and `?wait=N` (whole seconds, at most the caller provider's
cap) is a long poll. `GET /agent-peer/asks?open=1` answers `peerAsksResponseSchema`, at most 50. `POST /agent-peer/asks/:id/cancel` takes `{request_id}` and answers
`peerCancelResponseSchema`. `POST /agent-peer/asks/:id/ack` takes `{}` and answers
`peerAckResponseSchema`. `GET /agent-peer/requests/:id` answers
`peerObserveResponseSchema`, a start, an ask or a cancel. `PEER_ASK_STATUSES` names every
ask status, `not_sent` and `unknown` included. `PEER_ROUTE_ERROR_CODES` gains the codes
below, with the error body unchanged. `whoami.open_asks` and `chats[].open_ask` now carry
counts and ids, and `whoami` sends `left` for a set `maxOpenAsks` and `maxAsksPerDay`, with
no shape change. A wait over the cap is the existing 400 `invalid_request`. Feature constant
`PEER_ASKS_FEATURE` (28.109) is in `api/peers/asks.ts`. Migration 064 adds `peer_turns`. No
runtime protocol changes.

| Status | Code                   | When                                                                     |
| ------ | ---------------------- | ------------------------------------------------------------------------ |
| 404    | `unknown_ask`          | not one of the caller's own asks                                         |
| 404    | `unknown_request`      | not one of the caller's own request ids                                  |
| 409    | `peer_busy`            | the chat already has an open ask                                         |
| 409    | `asks_exceeded`        | the owner set `maxOpenAsks` and the caller has that many open            |
| 409    | `peer_off`             | the chat's `peer_control` is off                                         |
| 409    | `owner_took_over`      | the owner took the chat over                                             |
| 413    | `prompt_too_large`     | the prompt is over 60 KiB of UTF-8 after normalising                     |
| 400    | `prompt_control_bytes` | the prompt holds a control character other than tab and newline          |
| 400    | `deadline_too_long`    | the deadline is longer than the owner's `maxAskDeadline`                 |
| 409    | `results_full`         | the chat's result store holds only unread replies                        |
| 409    | `waiting_owner`        | a cancel while the chat probably waits on its owner: nothing was written |
| 409    | `uncertain`            | a cancel was claimed but its reply was lost: it is never sent again      |

Application **28.108** (peer agents X12) adds start. Additive: two rows join the local
agent peer route table, `POST /agent-peer/chats` (a strict `peerStartRequestSchema` with
no permission field, answering 201 `peerStartResponseSchema`) and `GET
/agent-peer/chats/:id` (one `peerChatSchema` entry). `PEER_ROUTE_ERROR_CODES` gains the
start refusals below. The error body is unchanged, and `budget_exhausted` and
`start_rate_exceeded` send `Retry-After`. `Session` gains an optional `peer` object
(`sessionPeerSchema`), absent for a chat no peer started, continued or adopted. The
local/SSH route `GET /api/sessions/:id/peers` answers `sessionPeersResponseSchema`.
`transcriptEventSchema` gains the markers `peer_started` and `peer_started_by`, sent only
to a page query with the new key `peers=1`, so a client parses them only after it asked.
A daemon before 28.108 refuses that key as any unknown key. `whoami` now also sends `left`
for a set `maxStartsPer10Min`, the chat's own starts in the last ten minutes. The field was
already optional, so its shape is unchanged. A selected runtime release that does not name
the agent answers `launch_options_unsupported` with 400 here, where create answers 409,
since each peer route code has one status. Feature constant `PEER_START_FEATURE` (28.108) is
in `api/peers/start.ts`. No runtime or database version changes.

| Status | Code                         | When                                                                                  |
| ------ | ---------------------------- | ------------------------------------------------------------------------------------- |
| 409    | `request_conflict`           | the caller used that request id for another body                                      |
| 409    | `account_unavailable`        | no such account in the caller's profile, by id or by label                            |
| 409    | `account_logged_out`         | the account is signed out                                                             |
| 409    | `account_peer_off`           | the account's `peer_access` is not `full` or `start_only`                             |
| 409    | `account_limited`            | a live chat of the account shows its limit, or its usage reads 95 per cent            |
| 400    | `effort_unsupported`         | the agent does not take that effort with that model                                   |
| 400    | `launch_options_unsupported` | the agent takes no model or effort, or not that mode, or the release does not name it |
| 409    | `model_refused`              | the agent refused the model (reserved for the adapters that recognise it)             |
| 409    | `folder_trust_required`      | the account has not trusted the caller's folder                                       |
| 409    | `peer_not_askable`           | the account's chats cannot take exact asks                                            |
| 409    | `depth_exceeded`             | the owner set `maxDepth` and the caller is at it                                      |
| 409    | `children_exceeded`          | the owner set `maxChildren` and the caller has that many live children                |
| 409    | `profile_peers_exceeded`     | the owner set `maxLive` and the profile has that many live peer chats                 |
| 409    | `worktree_writer_busy`       | a write start while a live write chat is in the same folder                           |
| 429    | `budget_exhausted`           | the owner set `maxStartsPerDay` and the root reached it                               |
| 429    | `start_rate_exceeded`        | the owner set `maxStartsPer10Min` and the caller reached it                           |
| 409    | `start_failed`               | creation failed and no chat exists                                                    |

Application **28.107** (peer agents X6) adds a model and effort on puddlang and huddle
spawns. Additive: the huddle parameter editor enum gains `model` and `effort`,
`puddlangSpawnSchema` gains optional `model` (`agentModelSchema`) and `effort`
(`agentEffortSchema`), and the existing local/SSH huddle Start and Apply routes gain one
refusal code. The parameter schema belongs to huddle source that only a 28.107 host admits.
The Spawn agent template gains the two optional parameters. Feature constant
`HUDDLE_SPAWN_LAUNCH_OPTIONS_FEATURE` (28.107) is in `api/huddle/spawn-options.ts`. Start
and Apply also answer the existing `launch_options_unsupported` and `effort_unsupported`
of session creation, with the same `details`. No reply or WS shape changes, and no
migration is added.

| Status | Code                         | When                                                                                 |
| ------ | ---------------------------- | ------------------------------------------------------------------------------------ |
| 400    | `invalid_launch_options`     | a `model` or `effort` binding is not a model name or an effort                       |
| 400    | `launch_options_unsupported` | the node binds no account, or an account's agent has no catalogue                    |
| 400    | `effort_unsupported`         | an account's agent does not take the effort with the model, `details`: `{ efforts }` |
| 409    | `launch_options_unsupported` | the selected runtime release does not name an account's agent                        |

A standalone puddlang `spawn` passes both to session creation, which answers the same
refusals before any session exists.

Runtime: the optional huddle capability `spawnOptions` accepts 2, still valid only with
`spawns: 1`, and 2 is advertised by default. 1 is skip alone (28.100). 2 is skip plus model
and effort. A graph with a `model` or `effort` parameter needs 2 at launch, Apply and owner
admission. An owner with 1 still runs a graph that only skips. An owner with 2 admits a
spawn's `model` or `effort` only when it equals the node's binding of that editor, and its
private `huddleSpawnRequestSchema` request then carries `model` and `effort`. Each is absent
otherwise, never null, so every other request, its intent digest and its receipt keep their
earlier shape. The huddle capability check is closed, so a 28.100 to 28.106 daemon does not
accept release or owner metadata that advertises `spawnOptions: 2`. The runtime protocol
stays 1.3. The host records the spawn only when the created session stores the same model
and effort.

Application **28.106** (peer agents X11) adds the agent peer routes and their read shapes,
in `api/peers/read.ts`. Additive: no existing shape changes. The routes are outside `/api`,
for the pinned peer helper alone (`PEER_ROUTES_FEATURE`). The helper sends
`Puddle-Peer-Helper: <number>` and every reply after an accepted peer token carries
`Puddle-Peer-Reply: <reply key>`. `PEER_SERVED_HELPERS` lists the helper numbers served,
today `[1]`, and any other number gets 409 `helper_outdated`. An error body is
`peerRouteErrorSchema`, `{ error: { code, message } }`, with `request_id` added only to 409
`grant_changed`. The codes and statuses are `PEER_ROUTE_ERRORS`: `not_set_up` 401,
`forbidden_host` and `forbidden_origin` 403, `not_found` 404, `helper_outdated` 409,
`not_permitted` 403, `invalid_request` 400, `request_too_large` 413, `host_maintenance` 503,
`rate_limited` 429 with `Retry-After`, `grant_changed` 409, `peer_control_off` 409,
`unknown_chat` 404 and `internal` 500. The reply shapes are the probe
(`peerProbeResponseSchema`, `{ helpers }`), `whoami` (`peerWhoamiResponseSchema`, with every
limit named as `{ limit, left? }`, `left` present only for a set limit that is counted), the
guide (`peerGuideResponseSchema`, served from X27), `peers` with its strict query
(`peerListQuerySchema`, `provider` and `all=1`) and reply (`peerListResponseSchema`, whose
`models` is the adapter's catalogue or the string `any`), and `chats`
(`peerChatsResponseSchema`). No value is null where null would not mean none, because the
helper prints null as "none". This was settled before 28.106 shipped. Every reply is strict.
The helper ignores fields it does not know, so a later minor may add some. No runtime or
database version changes.

Application **28.105** (peer agents X7) adds the owner's peer settings. Additive throughout.
`profileSettingsSchema` gains `peerControl`, a boolean that defaults to false, and
`peerLimits`, an object of nine optional whole-number limits of at least 1 (`maxDepth`,
`maxChildren`, `maxLive`, `maxStartsPerDay`, `maxMovesPerDay`, `maxAsksPerDay`,
`maxStartsPer10Min`, `maxOpenAsks`, `maxAskDeadline`) and `neverSkip`, false by default. An
absent limit means no limit. `PATCH /api/profiles/:id/settings` merges `peerLimits` field by
field through `mergeProfileSettingsPatch`: a limit sent as null is cleared, an absent one is
kept, and 0, a negative, a fraction or an unknown key is refused with 400 `invalid_request`.
Both keys stay on the host: settings export, import and the sync mirror never carry them.
`accountSchema` gains optional `peer_access` (`full`, `call_only`, `start_only` or `off`) and
`peer_note`, at most 280 characters with no control characters, or null.
`PATCH /api/accounts/:id` takes both, where null or an empty note clears the note. A new
account reads `full`, or `off` for an adapter that declares `peerAccessDefault`. Migration 062
sets existing Gemini CLI and Antigravity accounts to `off` and the rest to `full`.
`sessionSchema` gains optional `peer_control`, a boolean, absent while the chat follows the
profile. The new `PUT /api/sessions/:id/peer-control` takes `{peer_control: boolean | null}`
(`sessionPeerControlRequestSchema`, strict) and answers the session. A terminal or huddle
answers 400 `peer_control_agent_only`. Every new field is optional on the read schemas, which
were never strict, so an older client strips them. An older daemon drops the new PATCH
fields and answers 404 on the new route, so a client checks `PEER_SETTINGS_FEATURE` first.
The new route and the new fields are local/SSH only: a remote lease gets 403 from the profile
access default deny. The values are stored only. Nothing enforces them before X10.
Only the write schemas check content: `peerLimitsUpdateSchema` and `patchAccountRequestSchema`.
`profileSettingsSchema` reads a stored limit it cannot take as unset, a bad `neverSkip` as
false and a `peerLimits` that is not an object as the defaults, and `accountSchema` takes any
`peer_note` string and reads an unknown `peer_access` as `off`. So a value a later build
stores never makes a profile or the account list unreadable after a rollback. This changes
what a reader accepts, not what a writer sends, and was made before 28.105 shipped, so no
version moves.

Unversioned, on 28.104 and runtime 1.3 (peer agents X29): `RUNTIME_AGENT_CAPABILITIES.json`
gains an optional `promptAnswerKeepsTurn`, the literal 1, written by
`puddler --agent-capabilities` as `PROMPT_ANSWER_KEEPS_TURN`. It says this release's owner
keeps a running exact ask open when the owner approves the open permission dialog through
`answer-prompt`, so the turn's own reply settles the ask. A deny, free typing in the agent
terminal and an approve while no native turn runs still end the ask as human input. A release from before X29 omits the field,
and its owner ends the ask on every prompt answer. The daemon reads the field from the release
a live owner's binding pinned (`runtimePromptAnswerKeepsTurn`), failing closed. The file's
schema was already open, so an older daemon reads a newer file and ignores the field. The
`answer-prompt` request and its `prompt-answer` reply are unchanged, so no application version
changes, and no runtime protocol bump, following the K23 entry.

Unversioned, on 28.104 and runtime 1.3 (peer agents X3): `RUNTIME_AGENT_CAPABILITIES.json`
gains an optional `launchOptionAgents`, at most 64 adapter ids of 1 to 64 characters,
written by `puddler --agent-capabilities` as the adapters of that build that declare a
`launchOptions` catalogue (today `claude-code` and `antigravity`). It names the agents whose
model and effort the release's owner passes on. A daemon stores or launches a choice only for
an agent the selected release names, and refuses any other with the existing 409
`launch_options_unsupported` on create, agent-settings, resume, restart and migrate, where
`agent-settings` also reads `choose: "runtime_outdated"`. A release without the field but
with `launchOptions: 1` counts as `claude-code` and `antigravity`
(`LEGACY_LAUNCH_OPTION_AGENTS`), the agents with a catalogue when that flag shipped, so an
older owner never drops a choice for an adapter that gains a catalogue later. A malformed
list makes the whole file unreadable, which refuses every choice. The file's schema was
already open, so an older daemon reads a newer file and ignores the list. No request, reply
or error shape changes, so no application version changes, and no runtime protocol bump,
following the K23 entry.

Application **28.104** (peer agents X2) adds the per-adapter effort check. Additive: each model
entry of `agentLaunchOptionsSchema` (`GET /api/agents` and the agent settings reply) gains an
optional `efforts`, the levels the agent takes with that model, for an agent whose levels
differ per model. Model entries were never strict, so an older client strips the key and
keeps the adapter's `efforts`. Creation and `PUT /api/sessions/:id/agent-settings` refuse an
effort the agent does not take with the chosen model with 400 `effort_unsupported`, after
the catalogue check and before the runtime release check, so nothing is stored or launched.
Its `details` are `effortUnsupportedDetailsSchema` in `api/agents/sessions.ts`, `{efforts}`,
the levels `effortsFor` allows for that model: a listed model's own list, else the adapter's,
and the union of every listed level for a model the catalogue does not list or for no model.
`errorResponseSchema` already allows any `details`, and the code is a new string, so an older
client shows the message. No existing request, reply or WS shape changes. Only the Claude
Code and Antigravity catalogues exist yet, and both list every shared level, so no choice
they accepted before is refused. No runtime capability or migration is added.

Unversioned, on 28.103 and runtime 1.3 (peer agents X9): `RUNTIME_AGENT_CAPABILITIES.json`
gains an optional `peerHelper`, a positive integer, written by `puddler --agent-capabilities`
as `PEER_HELPER_VERSION` (1). It is the number of the peer helper, `puddle-peer.mjs`, that
this release's owner pins into every agent runtime beside the adapter's own helpers. The
helper sends the same number in a `Puddle-Peer-Helper` header on every request to
`/agent-peer`. Every change to the helper's verbs, options or request shapes bumps it. A
release from before X9 omits the field and pins no helper. The file's schema was already
open, so an older daemon reads a newer file. No daemon route serves `/agent-peer` yet, so
no application version changes, and no runtime protocol bump, following the K23 entry.

Application **28.103** (artifacts and schedules A11) adds the latest run read. Additive: one
new local/SSH route, `GET /api/huddle/:profile/sessions/:sid/runs`, with reply
`huddleRunsSchema` in `api/huddle/runs.ts`, `{latest: {session_id} | null}`, and feature
constant `HUDDLE_RUNS_FEATURE` (28.103). `latest` names the newest chat any owner of the huddle
placement spawned, by the chat's creation time, skipping archived chats, or null. The daemon
reads its own spawn mappings, so no owner connection, history page or ledger copy is needed.
It refuses another profile (403 `profile_scope`), a placement that is not a huddle (400
`not_huddle`) and a remote lease (403 `profile_scope`), as the other huddle routes do. No
existing request, reply or WS shape changes, and no runtime capability or migration is added.
An older daemon answers 404, so a client asks only at this floor.

Application **28.102** (artifacts and schedules A9) adds quiet huddle owner paging.
Additive: the private owner requests `operation-page`, `spawn-page` and `lifecycle-page`
accept an optional `unsettled: true`. With it the owner returns only prepared, dispatched
or unknown operations, and on the spawn lane also spawns whose cleanup is pending. The
reply shape is unchanged. No route, reply or WS shape changes, and no migration.

Runtime: one new optional huddle capability, `quietPaging: 1`, with no dependency on other
capabilities and advertised by default. An owner without it refuses the flag, and the
daemon sends the flag only to an owner that advertises it. An older daemon's closed
capability schema refuses runtime metadata that advertises it. The runtime protocol stays
1.3.

Application **28.101** (artifacts and schedules A8) adds the huddle execution cleanup policy
`stop-completed`. Additive: the `execution.cleanup` enum of `huddleDefinitionSchema` gains
`stop-completed`, with feature constant `HUDDLE_COMPLETED_CLEANUP_FEATURE` (28.101). The
policy belongs to huddle source that only a 28.101 host admits, so a client offers it only
at that floor. No route, reply or WS shape changes. The default stays `stop-owned`.

Runtime: one new optional huddle capability, `completedCleanup: 1`, valid only with
`spawns: 1` and advertised by default. A graph that chooses `stop-completed` needs it at
launch, Apply and owner admission, so an older owner never sees the policy. Such an owner
requests cleanup only when an execution completes, in the same ledger transaction, and
releases the cleanup of a failed, timed out, interrupted or stopped execution. Its spawn
page marks each operation of such an execution with the optional `policy:
"stop-completed"`, absent otherwise, so other operations keep their shape. The private
owner request `spawn-cleanup-release` (`{scope}`, reply `spawn-released` `{operationId}`)
moves a pending cleanup to released, only for a completed execution under this policy. The
host sends it in place of a stop when the owner took the chat over or automatic continue
still has a limit of the chat to decide or a switch of it under way. The huddle capability
schema is closed, so an older daemon does not accept release or owner metadata that
advertises `completedCleanup`. The runtime protocol stays 1.3. Database migration 060 adds
`huddle_runtime_spawns.completed_stop`, which marks a stop requested by this cleanup.

Application **28.100** (artifacts and schedules A6) adds skip permissions on huddle spawns.
Additive: the huddle parameter editor enum gains `permissions`, `puddlangSpawnSchema` gains
optional `skip_permissions` (boolean), and the existing local/SSH huddle Start and Apply
routes gain one refusal. The parameter schema belongs to huddle source that only a 28.100
host admits. An older client reads the refusal through `errorResponseSchema` and shows its
message. The schema of its `details` is `huddleSkipRefusalSchema` in
`api/huddle/skip-permissions.ts`, with feature constant `HUDDLE_SKIP_PERMISSIONS_FEATURE`
(28.100). No reply or WS shape changes, and no migration is added.

| Status | Code                           | When                                                                                                                |
| ------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| 409    | `huddle_skip_unavailable`      | `details`: `reason` `adapter`, `profile`, `account` (the first gate that refuses) or `no_account`, and `account_id` |
| 400    | `skip_permissions_unsupported` | a standalone puddlang programme asks `spawn` for `skip_permissions: true`                                           |

Runtime: one new optional huddle capability, `spawnOptions: 1`, valid only with `spawns: 1`
and advertised by default. A graph with a `permissions` parameter needs it at launch, Apply
and owner admission, so an older owner never sees one. Such an owner admits a spawn with
`skip_permissions: true` only when the node binds the parameter to `"true"`, and its private
`huddleSpawnRequestSchema` request then carries `skipPermissions: true`. The field is absent
otherwise, never false, so every other request, its intent digest and its receipt keep their
earlier shape. The huddle capability schema is closed, as for each earlier optional huddle
capability, so an older daemon does not accept release or owner metadata that advertises
`spawnOptions`. The runtime protocol stays 1.3. The host checks the account's three gates
again before creation and records the spawn only when the created session stores the same
choice.

Application **28.99** (artifacts and schedules A5) adds folder trust before huddle spawns.
Additive: one new refusal of the existing local/SSH huddle Start and Apply routes,
`POST /api/huddle/:profile/sessions/:sid/start` and `.../apply`. Older clients already read
any 409 through `errorResponseSchema` and show its message. The schema of its `details` is
`huddleFolderTrustRefusalSchema` in `api/huddle/folder-trust.ts`, with feature constant
`HUDDLE_FOLDER_TRUST_FEATURE` (28.99). No reply, request or WS shape changes, and no runtime
capability or migration is added.

| Status | Code                           | When                                                                                                          |
| ------ | ------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| 409    | `huddle_folder_trust_required` | `details`: `reason` `no_source` (no account accepted the folder) or `busy` (account in use), and `account_id` |

A node that binds an account and a worktree is checked for each pair whose agent has folder
trust hooks. When the account has not accepted the folder, Start and Apply carry the answer
of the most recently active logged-in account of the same agent that accepted it, as artifact
chats do (28.98), or refuse. The check reads only and comes before anything is written, and
the carry comes after every other refusal, inside the launcher's admission for Start. A node
whose `mode` parameter resolves to `headless` is not checked for an agent that does not ask
in headless launches (Claude Code). An agent whose answer cannot be read within the cap
refuses with the existing `huddle_execution_unsupported`. A spawn reads only the account's
own answer and fails the run when it is missing, unless it is headless for such an agent.
That failure is a worker error, not a wire shape.

Application **28.98** (artifacts and schedules A3) adds artifact chats. Purely additive: a
new route that no older client calls, and an older daemon answers it 404. Local/SSH only:
the profile access middleware refuses the path for a remote lease and the connector has no
row for it. Schemas are in `api/artifacts.ts`, beside the artifact link matcher. Feature
constant `ARTIFACT_CHAT_FEATURE` (28.98). No UI calls the route yet.

- `POST /api/projects/:id/artifacts/chats` takes `artifactChatSchema`, strict: `mode`
  (`publish`, `republish`, `update` or `save-live`), `worktree` (an absolute path, at most
  4,096 units), `file` (relative, `/` separated, at most 1,024 units), `account_id`,
  `title` (1 to 160 units) and an optional `link` (at most 2,048 units). `file`, `title` and
  `link` hold no control character. It answers 201 with `artifactChatReplySchema`, `{ session }`,
  the new chat's ordinary session shape. The body may be at most 64 KiB.
- `publish` takes no link. The other modes need a link `artifactLinkOf` accepts, and
  `update` and `save-live` refuse a Claude app link (`kind: 'artifact'`). The prompt holds
  only the canonical address built from the link's id, never its query or fragment.
- Limits: `ARTIFACT_CHAT_LIMITS` (`titleChars` 160, `fileChars` 1,024, `worktreeChars`
  4,096, `linkChars` 2,048, `fileBytes` 16 MiB) and `ARTIFACT_SOURCE_EXTENSIONS`
  (`.html`, `.htm`, `.md`, compared without case).

| Status | Code                        | When                                                                                     |
| ------ | --------------------------- | ---------------------------------------------------------------------------------------- |
| 400    | `invalid_id`                | the project id is not 10 hex digits                                                      |
| 400    | `invalid_request`           | a body out of shape                                                                      |
| 400    | `unknown_worktree`          | not absolute, a Windows share or device path, or not a registered worktree's spelling    |
| 400    | `invalid_artifact_file`     | `details.reason`: `outside`, `link`, `missing`, `not_file`, `type` or `too_large`        |
| 400    | `invalid_artifact_link`     | `details.reason`: `required`, `not_artifact`, `claude_app` or `unexpected`               |
| 400    | `foreign_account`           | the account belongs to another profile                                                   |
| 400    | `artifact_chat_unsupported` | the account's agent has no artifact chat prompt                                          |
| 400    | `artifact_prompt_unsafe`    | Windows: the agent starts through cmd.exe and the title or label holds `%`, `!` or `"`   |
| 404    | `not_found`                 | no such project or account                                                               |
| 409    | `account_logged_out`        | the sign-in check said logged out or did not answer, `details.login` as on 28.94         |
| 409    | `agent_launch_failed`       | the agent refused the launch, for example its version could not be read                  |
| 409    | `folder_trust_required`     | `details.reason`: `no_source` (no account accepted the folder) or `busy` (target in use) |
| 413    | `invalid_request`           | a body past 64 KiB                                                                       |
| 403    | `profile_scope`             | a remote lease                                                                           |

Any other refusal of the ordinary session create (`POST /api/sessions`) may also come, with
its own code and status. These come before folder trust is carried: 400 `detached_worktree`
and `chat_project_shared`, 409 `chat_folder_off_branch`, the Windows prompt budget measured
on the text the create sends, and 507 `storage_full`. A worktree changed between the checks
and the create can still refuse after the carry.

Application **28.97** (memory and history M18a) adds project memory. Purely additive.
Local/SSH only: the profile access middleware refuses the paths for a remote lease and the
connector has no row for them. Schemas are in `api/workspace/memory.ts`. Feature constant
`PROJECT_MEMORY_FEATURE` (28.97). No UI calls these routes yet.

- `GET /api/projects/:id/memory` answers `projectMemoryListSchema`: `project_id`,
  `shared_config` and one entry per agent whose adapter has the `memoryPlaces` hook. An entry
  is `found` with its places, or `unavailable` with a reason (`hashed`, `bare`,
  `no_main_worktree`, `git_failed`, `repository_missing`) and no places, always with status 200. `refused` counts folders that exist but failed the guard, and folders Puddle could not look in (a file system refusal such as `EPERM`), which never hide the other places. A place carries `id`, `kind`
  (`shared`, `store`, `account`), `account_id`, `path`, `named_by_puddle`, `busy`, at most 256
  `files` (`name`, `size`, `mtime_ms`), at most 64 `not_shown` entries (`link`, `folder`,
  `other`), `not_shown_more` and `cut`. Only places that exist now are listed. `mtime_ms` in every reply
  is any finite number: a file dated before 1970 has a negative one.
- `GET /api/projects/:id/memory/:place/:name` answers `projectMemoryFileReplySchema`: `text`,
  `shown_bytes`, `sha256` (of the whole file, null when cut), `read_only` and `editable`.
  `read_only` holds `cut`, `not_utf8`, `bom`, `cr`, `link`, `not_md`, `not_file` and `busy`, in
  that order, each at most once. `editable` is true exactly when it is empty.
- `PUT /api/projects/:id/memory/:place/:name` takes `projectMemoryWriteRequestSchema`,
  `{ text, expected_sha256 }` and nothing else, and answers `projectMemoryWriteReplySchema`,
  `{ size, mtime_ms, sha256 }`. It replaces the text of one existing editable `.md` file. The
  text is at most 256 KiB of UTF-8, with no lone surrogate, no carriage return and no leading
  byte order mark. Nothing is ever created or deleted.
- A place id is the first 22 base64url characters of a SHA-256 of the profile, the agent, the
  kind, the account and the project's store key. It holds no path, and it changes when the key
  changes.
- A file name is matched to a folder entry byte for byte, as UTF-8, among the first 4,096
  entries. The client sends it with `encodeURIComponent`. A name that is not valid UTF-8, holds
  U+FFFD, is longer than 1,024 UTF-16 units or (on Windows) is not a valid Windows name is never
  sent and cannot be read.
- Limits: `PROJECT_MEMORY_LIMITS` (`files` 256, `readBytes` 262,144),
  `PROJECT_MEMORY_SCAN_ENTRIES` 4,096, `PROJECT_MEMORY_NOT_SHOWN_NAMES` 64,
  `PROJECT_MEMORY_NAME_UNITS` 1,024. The PUT body may be at most six times `readBytes` plus
  16 KiB.

| Status | Code                 | When                                                                                           |
| ------ | -------------------- | ---------------------------------------------------------------------------------------------- |
| 400    | `invalid_id`         | the project id is not 10 hex digits                                                            |
| 400    | `invalid_request`    | a place id out of shape, an empty or too long name, a body out of shape                        |
| 413    | `invalid_request`    | a body past the byte limit                                                                     |
| 404    | `not_found`          | no such project, place or file now, or not found in the first 4,096 entries (`details.cut`)    |
| 409    | `memory_changed`     | the file's bytes no longer hash to `expected_sha256`                                           |
| 409    | `memory_busy`        | `details.cause` `live` by the live session rule, or `file_in_use` for a Windows rename refusal |
| 409    | `memory_read_only`   | the file cannot be changed in Puddle, `details.reasons`                                        |
| 503    | `memory_unavailable` | git did not answer, or a file system failure other than the above                              |
| 507    | `storage_full`       | the volume is full                                                                             |
| 403    | `profile_scope`      | a remote lease                                                                                 |

Application **28.96** (memory and history M16c and M16d) adds the continue operation. Purely
additive. Local/SSH only: the profile access middleware refuses every path below for a remote
lease, the daemon drops the event for remote leases and the connector has no row for any of
them. Schemas are in `api/history/continue.ts`. Feature constant `HISTORY_CONTINUE_FEATURE`
(28.96).

- `POST /api/profiles/:id/history/archive/:uuid/continue` takes
  `historyContinueStartRequestSchema`, `{ name, account_id }` and nothing else, at most 4 KiB
  (413 `request_too_large`). It checks everything with no write and answers 202 with the
  operation's first state. The work then runs in the daemon. Its refusals are the keys of
  `HISTORY_CONTINUE_REFUSALS`, each with its status. A refusal starts nothing. Any other refusal
  code, or a listed code with another status, is sent as 409
  `agent_launch_failed` with a fixed message.
- `GET /api/profiles/:id/history/continues` answers `historyContinueListSchema`: the profile's
  current operation and its last ended one, in memory only, so a daemon restart forgets them.
- `DELETE /api/profiles/:id/history/continues/:continue` cancels a running operation and answers
  204, also for one that has already ended. 400 `invalid_continue` for an id that is not 16
  lower-case hex digits, 404 `not_found` for an id the profile does not hold, 409
  `history_continue_committed` once the project is registered.
- `GET /api/projects/:id/continued` answers `historyContinuedSchema`: `{ continued: { uuid,
built_at } | null }`, read from the chat project's own `history/source.json`. Null for a code
  project, a chat project with no whole source and a removed one.
- The state, `historyContinueSchema`, is strict like `HistoryImport`, so a later field needs an
  opt-in. It carries `id`, `uuid`, `name`, `account_id`, `state` (`running`, `done`,
  `failed`, `cancelled`), `step` (`checking`, `building`, `registering`, `recording`, `starting`,
  `removing`), `progress` (`{ bytes_read, bytes_total, parts }` while building, else null),
  `project_id`, `session_id`, `built`, `launch` (started, or not started with a code of
  `HISTORY_CONTINUE_LAUNCH_CODES` or `launch_failed`), `error` (a code of
  `HISTORY_CONTINUE_END_CODES` and its status), `folder_left`, `started_at` and `ended_at`.
  M16c added the two code lists as plain constants, and this minor puts them on the wire. The
  state has no profile id: only the `history-continue` WS message carries `profile_id`.
- WS `{t:'history-continue', profile_id, id, state, step, progress}`: at most four a second per
  operation while it runs, its final state always sent. It carries no title, path or text.
- `POST /api/profiles/:id/history/imports` can answer 409 `history_continue_running` while a
  continue of the profile runs.
- The preflight's `running` (28.95) is now filled: true while a continue of the profile is
  reserved or running. No change of type or meaning.
- The preflight never answers 409 `history_archive_newer`, which the 28.95 entry lists: a
  newer chat file makes its cost `unknown` instead. No wire change.

Application **28.95** (memory and history M16b) adds the continue preflight. Purely additive.
Local/SSH only: the profile access middleware refuses the path for a remote lease and the
connector has no row for it. Schemas are in `api/history/continue.ts`. Feature constant
`HISTORY_CONTINUE_PREFLIGHT_FEATURE` (28.95).

- `GET /api/profiles/:id/history/archive/:uuid/continue/preflight?account_id=<n>` answers
  `historyContinuePreflightSchema`: `import_account_id`, `artifacts`, `cost`, `folder_trust`,
  `edit_paths`, `launch`, `room`, `continued`, `running` and `import_running`. A field that
  could not be read is `{ state: 'unknown', reason }`, the reason one of
  `HISTORY_CONTINUE_UNKNOWN`. The query is `historyContinuePreflightQuerySchema`. Refusals:
  400 `invalid_id`, `invalid_chat`, `invalid_query`, `foreign_account`, `unknown_agent_type`,
  404 `not_found`, 409 `continue_unsupported`, `history_archive_newer`,
  `history_path_unsafe`, 503 `history_archive_changed`, `host_maintenance`,
  `history_unavailable`.
- The archive page header gains optional nullable `account_id`: the import account's id
  when the manifest records it for this version of the chat.
- `GET /api/agents` gains optional `history_continue: true` for an agent that can continue
  an archived chat.
- `accountLoginDetailSchema` names the existing unversioned `details.login` of a 409
  `account_logged_out` (`logged_out` or `unanswered`).

Application **28.94** (memory and history M14b) adds `GET /api/profiles/:id/history-skill`,
the history skill report: for each Claude account of the profile, in list order, one state of
`installed`, `off`, `install_due`, `removal_due`, `edited`, `owner_skill`, `link_refused`,
`blocked`, `ledger_unreadable`, `foreign` or `failed`, plus the profile's shared skills check
(`off`, `clear`, `conflict` or `failed`), the setting as read (`enabled`) and `accounts_cut`
when more than 64 accounts exist. Computed on each read, it writes nothing. 400 for a query,
404 for an unknown profile, 503 `host_maintenance` while the profile is being deleted. Purely
additive. Local/SSH only: the profile access middleware refuses it for a remote lease and the
connector has no row for it. Schemas are in `api/history/skill.ts`. Feature constant
`HISTORY_SKILL_FEATURE`. Clients show the `historySkill` setting (added in M12a's minor) only
from this minor.

Application **28.93** (memory and history M12b) adds the local agent history routes.
Purely additive. Feature constant `HISTORY_AGENT_FEATURE` (28.93), schemas in
`api/history/agent.ts`.

- `GET /agent-history/search?q=&limit=` answers `agentHistorySearchResponseSchema`: up to
  10 conversations, up to three hits each, an excerpt, a time and a `puddle://` link per
  hit (null when the record has no uuid a link can name), coverage, `incomplete` and
  `trimmed`. The caller's own current conversation is left out.
- `GET /agent-history/context?link=&before=&after=` answers
  `agentHistoryContextResponseSchema`: at most 20 user and assistant messages around the
  message the link names, at most 20 KiB of escaped text in all, with `more_before`,
  `more_after`, `left_out` and `trimmed`.
- Both read only a history grant's token from `Authorization: Bearer`. They refuse every
  `Origin` header, any host but loopback with the daemon's port, any method but GET, and
  repeated or unknown query keys. They are outside `/api`, so no lease, connection token or
  remote route reaches them, and the connector has no row for them.
- Every reply sent after the token was accepted, success or error, carries the grant's reply
  key in `Puddle-History-Reply`. No earlier reply does.
- Errors are `agentHistoryErrorSchema`, `{v: 1, error: {code, message}}`, with each code's
  status in `AGENT_HISTORY_ERRORS`. A 429 carries `Retry-After`.
- A request with an accepted token and no query answers 400 `invalid_query` with the reply
  header, before maintenance admission, the limits or any search. A skill uses it as a
  probe, and it counts against no limit.

`v: 1` fixes every bound in `AGENT_HISTORY_LIMITS`, every enum value, every error code and
its status, and the probe answer above. A later minor may add fields. Widening a bound,
adding a value or changing a status needs `v: 2`. The owner's search, link, transcript and
archive replies do not change. No runtime, database or remote-framing version changes.

Application **28.92** (memory and history M12a) adds the profile setting `historySkill`,
a boolean that defaults to `true`. GET now always returns it, and PATCH refuses a value
that is not a boolean with 400. Older clients ignore the key. An older daemon keeps it as
an unknown setting and does nothing with it. No runtime, database or remote-framing
version changes.

Application **28.91** (memory and history M10d) adds an optional one-shot `reveal: {cursor}`
to the private desktop project route request and its `navigate-project` command
(`desktopProjectRevealSchema`, a cursor of 1 to 1,024 characters), and the preload
capability `windows.chatReveal`. The renderer sends a reveal only with that capability.
Older shells and renderers parse the route with their own schema and strip it, so the
session opens there as a plain navigation. It is never persisted: not in the window route,
the window state, the reopen record, an arrangement or a transfer record. No daemon,
runtime, database or remote-framing version changes.

Application **28.90** (memory and history M9b) adds past-chat links. Purely additive.
Local/SSH only: the profile access middleware refuses both paths for a remote lease and the
connector has no row for them. Schemas are in `api/history/resolve.ts` and
`api/agents/transcript.ts`. Feature constant `HISTORY_LINKS_FEATURE` (28.90).

- `GET /api/profiles/:id/history/resolve?link=<link>` answers `{result:'target', target}`, with
  the same target as a search hit, or `{result:'moved'}` (SPEC §6). The one `link` key is parsed
  by `api/history/links.ts`: anything it refuses, a repeated or unknown key is 400
  `invalid_query`. A link naming another profile is 404 as an unknown profile is. 503
  `history_busy` when there is no index window, four already wait, a slot or lookup waits two
  seconds, or the source cannot be caught up in time. 503 `history_unavailable` when the
  transcript cannot be read now. 503 `host_maintenance` while the profile is being deleted.
  `moved` only when no indexed message with that record uuid is in the conversation.
- `GET /api/profiles/:id/history/conversations/:agent/:ref/transcript?before=&after=&limit=`
  answers `TranscriptPageResponse`, the session transcript route's page shape, with no events.
  Its query is `historyConversationPageQuerySchema`, the session route's query without `agent`:
  a request with `agent` is 400 `transcript_invalid_request`. `transcriptPageQuerySchema` parses
  exactly as before. Every refusal is 404 `{code:'not_found', message:'No such conversation'}`.
  A passing fault is 503 `history_busy` or `history_unavailable`. File read errors keep the
  session route's `transcript_*` codes.

Application **28.89** (memory and history M9a) adds past-chat search. Purely additive.
Local/SSH only: the profile access middleware refuses the path for a remote lease, the
connector has no row for it, and both drop the new event for a remote lease. Schemas are in
`api/history/search.ts`. Feature constant `HISTORY_SEARCH_FEATURE` (28.89).

- `GET /api/profiles/:id/history/search?q=&scope=&project=&limit=&client=` answers
  `{conversations, coverage, cut, partial, project_cut}` (SPEC §6). Every control character of
  `q` becomes a space and the ends are trimmed: fewer than 2 or more than 200 characters left,
  a repeated or unknown key, or a value out of shape is 400 `invalid_query`. 400
  `history_query_empty` when no word has a token, 404 for an unknown profile or a project of
  another profile, 409 `history_superseded` for an older search with the same `client`, 503
  `history_busy` when there is no index window, eight already wait, or the worker has not
  started it two seconds after admission, 503 `history_slow` past its two seconds in the
  worker, 503 `history_unavailable` when the index cannot be opened, and 503
  `host_maintenance` while the profile is being deleted. The web (M11a, no bump) parses this
  reply strictly, so a field added to it later must be asked for by the caller and an older
  page never meets a field it refuses.
- A hit's `target` is `session` (project, session, cursor), `conversation` (agent provider,
  ref, cursor) or `archive` (uuid, message or null). The cursor is an entry cursor of
  `GET /api/sessions/:id/transcript`.
- WS `{t:'history-index', profile_id, coverage}` with coverage
  `{known, caught_up, parked, building, stopped}`, at most once a second per profile while the
  index builds and always when a window ends.
- `api/history/links.ts` is a data-only parser and formatter for
  `puddle://chat/<profile>/<agent>/<ref>?m=<record uuid>` and
  `puddle://archive/<profile>/<uuid>[?m=<n>]`. 28.90's resolve route uses it.

Application **28.88** (memory and history M6) adds reads of the Claude app archive. Purely
additive. Local/SSH only: the profile access middleware refuses every path below for a remote
lease and the connector has no row for them. Schemas are in `api/history/archive.ts`. A chat
uuid that is not a lower-case uuid is 400 `invalid_chat` on every route, and a chat not in the
archive is 404 `not_found`. While the profile is being deleted every route here answers 503
`host_maintenance` and an artifact download in progress is ended. An archive file of the wrong
type (a link, a folder, a FIFO) is 409 `history_path_unsafe` and is never opened. Messages are
fixed sentences, never a title, text or path.

- `GET /api/profiles/:id/history/archive?cursor=&q=&limit=` answers a page of at most 200 chats,
  newest first by updated, then created, then uuid, with `total`, `matched` and an opaque `next`
  cursor. `q` (1 to 200 characters) is a case-insensitive substring of the title, matched as plain
  text on the server. Each chat carries uuid, title (cut at 1000 characters, `title_cut`), dates,
  message and artifact counts, account, continued projects (at most 50, `continued_cut` true
  when there were more) and its count of superseded copies. `rebuilt` says when a missing or corrupt manifest was rebuilt, or a readable one
  was reconciled with the chat files on disk (`reason` `reconciled`: files it lacked adopted,
  entries whose file was gone dropped, chats an ended import changed read again), and what was
  lost with it: account ids, continued projects. A reconcile whose manifest write stays busy still
  answers its chats, and the next list writes it. 400 `invalid_query` or `invalid_range` (a cursor
  this archive never gave), 409 `history_archive_newer`, 503 `history_busy` when the worker stays
  busy for two seconds, or when a rebuilt manifest cannot be written.
- `GET .../archive/:uuid?from=&before=&part=&limit=` answers the chat's header (front matter
  and artifact table, at most 1000 entries) and up to 100 messages, at most 256 KiB: forward from
  message `from`, or backward ending at message `before - 1` (a number past the end is the end),
  so paging back from a page's `first` meets every message once. `from` and `before` are
  exclusive. Each message is typed parts: `prose`, `thinking`, `tool-call`, `tool-result`,
  `attachment` and `unknown`, each with its file `offset` and `length` and the bytes `shown`, and
  `first_part`, the index of its first listed part. A fenced part over 64 KiB is cut at a
  character boundary. A message lists at most 1000 parts, and one sent alone lists parts until
  one spends the page. Then `rest` {offset, length, part} names the next part, and
  `?from=<n>&part=<part>` answers that message alone from there (`part` needs `from`). 503
  `history_archive_changed` when the file changed while read, `history_busy` as above.
- `GET .../archive/:uuid/block?offset=&length=` answers at most 256 KiB as
  `application/octet-stream`, only inside one part (a fence's content or a prose run), checked
  against the file. `x-puddle-part` names the part's type. A fence's range is its raw bytes. A
  prose range has the archive's escape removed from each line that starts inside it, so it can be
  shorter than `length`, and the next range still starts at `offset + length`. The client joins
  ranges before decoding. 400 `invalid_range` otherwise.
- `GET .../archive/:uuid/artifacts/:n` streams recovered artifact `n` (a positive decimal without
  leading zeros, else 400 `invalid_artifact`) as `text/plain; charset=utf-8`, at most 16 MiB (413
  `artifact_too_large`), as an attachment with `nosniff`, `default-src 'none'; sandbox`,
  `no-store` and `no-referrer`. It serves only from a folder bound to the chat file's current
  version. One left from another version, missing while the chat says it has artifact files, or
  unmarked with the artifact's file in it for a chat written before archive format 2, is 409
  `artifacts_held` until a later import writes the folder again.

Application **28.87** (memory and history M5) adds Claude app export imports and the profile
deletion guard. Local/SSH only: the profile access middleware refuses every path below for a
remote lease, the connector has no row for them, and both new WS messages are dropped for every
remote lease and by the connector.

- `POST /api/profiles/:id/history/imports` takes a multipart body: one `account_id` field, one of
  the profile's accounts, then 1 to 8 file parts. It answers 202 with a strict `HistoryImport` once
  the body is staged, and the import runs outside the request. Errors are 400 `invalid_account`,
  `account_required`, `invalid_upload`, `nothing_uploaded` and `history_import_not_zip`, 409
  `history_import_running`, `history_import_cancelled` (cancelled during its upload) and
  `history_path_unsafe`, 413 `history_import_too_large` with `details.limit` (`parts`,
  `partBytes` or `totalBytes`), 503 `host_maintenance`, `history_busy`, `storage_unavailable` and
  `history_unavailable`, and 507 `storage_full`, also when the free space runs out as the bytes
  pass. A body without Content-Length is 411 `length_required` before anything is staged (a
  browser's form upload always declares one). No byte for 10 minutes is 408
  `history_upload_idle`. A staging file error is 500 `history_import_failed`, and a form the
  parser cannot read 400 `invalid_upload`. Every message is a fixed sentence, never a path or
  text from the export.
- `GET .../history/imports` answers `{running, last}`. `GET .../history/imports/:import` answers
  `{import, report}`, the report strict and bounded, null while the import runs. The report's
  `artifacts` counts `written`, `too_large`, `path_too_long`, `not_written` and `held`, the chats
  whose new artifacts folder could not be put in place. Its strict `members` says what the export
  reader met: `conversations_read`, `ended_early` `{part, member, items}`, `wrong_shape`
  `{part, member}` (1,000 rows shared by the two lists, the rest counted in `omitted`) and
  `unopened`. A member is only ever one of the fixed `HISTORY_IMPORT_MEMBERS`. An import that read
  no conversation and found no whole `conversations.json` ends `failed` with
  `history_import_unreadable`. 400
  `invalid_import` for a malformed id, 404 `not_found` for an unknown one. `DELETE .../history/imports/:import`
  cancels and answers 204, idempotently.
- WS `history-import` `{profile_id, import}` reports progress, at most four a second per import,
  and always the final state. WS `history-changed` `{profile_id}` is sent once when an import ended
  having changed the archive. Both go to every local/SSH status subscriber, whose leases are
  host-wide.
- `DELETE /api/profiles/:id` takes an optional strict query `history=delete`. A profile holding
  agent conversations or archived Claude app chats is refused with 409 `profile_has_history`, its
  `details` `{conversations, archived_chats, partial?, importing?}`, unless the query is present. `partial: true`
  says a bounded count stopped with entries unread, so the counts are a floor, or that something
  other than a folder is where the archive goes. `importing: true` says a history import is staged,
  uploading or running, which is refused the same way even with no chat counted yet. The refusals
  that came before (404, 409 `profile_in_use`) still come first and are unchanged. A confirmed
  deletion first moves the profile folder aside under a private name. When it cannot (a file in it
  held open on Windows), the deletion is refused with 409 `profile_folder_busy`, or 507
  `storage_full` on a full disk, and nothing changes. When the rows cannot be deleted after the
  move and the folder cannot be put back either, the reply is 500 `profile_folder_stranded`: the
  profile is still there, and the next profile deletion puts its folder back.
  The rows go next, then the folder's files, removed without blocking the daemon. When some could
  not be removed the reply is 200 `{files_left: true}` (`deleteProfileResponseSchema`), not 204.
  The profile is gone, and the next profile deletion or a host purge removes what was left. A
  client that reads only the status sees a success either way. The message names both
  counts and says confirming needs a newer Puddle, so an older client that shows only the message
  is understandable. An older client cannot delete such a profile, the one break this minor
  accepts. An unknown query value is 400 `invalid_query`.
- The selected host helper gains `--count-purge-history`, whose private output is the strict
  `hostPurgeHistorySchema` (counts only). A CLI asks for it only from a 28.87 host, so an older
  helper never receives the unknown action. Windows refuses it with the other purge actions.

`HISTORY_IMPORT_FEATURE` names the minor for clients. No runtime, database or remote-framing
version changes.

Application **28.86** (K25 review) lets the migration dialog say when a switch by hand would be
refused for turning skip-permissions off. `GET /api/agents` gains an optional
`skip_downgrade_check: true`, sent only for an agent whose host may refuse a resume or switch that
turns skip-permissions off, because the agent keeps running a conversation with the permissions it
saved (Codex 0.154+). The agent object is not strict, so an older browser ignores it.
`GET /api/sessions/:id/migrate/preflight` takes an optional `permissions=1` beside `account_id`,
and only then does its reply carry an optional boolean `skip_downgrade_refused`, true when migrate
would answer 409 `skip_downgrade_unsupported` before stopping anything. The reply schema is strict
and a 28.80 browser already names a target, so the host sends the field only to a request that asks
for it: an older browser never receives it. An older host ignores the query key, so a 28.86 browser
asks only a 28.86 host and reads a missing field there as not refused. The field is not part of the
fingerprint, and migrate checks again. Local/SSH only, like the route. No runtime, database or
remote-framing version changes.

Unversioned, on 28.85 and runtime 1.3 (K23): `RUNTIME_AGENT_CAPABILITIES.json` gains an
optional `providers`, the adapter ids the release's owner registers (at most 64, each 1 to 64
characters), written by `puddler --agent-capabilities`. An agent added after releases began
listing them launches only on a selected release that names it, because an owner without its
adapter would fail after the launch intent was written. A release from before K23 omits the
field and reads as listing none, so such an agent is refused with 409
`agent_runtime_unsupported` before anything is written. The file's schema was already open, so
an older daemon reads a newer file. No runtime protocol bump, following the C28 entry below.

Application **28.85** (K23) adds an optional `single_account` object to each agent of
`GET /api/agents`, `{note}`, sent only for an agent that keeps one sign-in for the whole computer
user outside its config dir. The note is the adapter's own sentence, 1 to 400 characters without
control characters. A host holds at most one account of such an agent across every profile, and
`POST /api/accounts` refuses another with 409 `single_account`, the note as its message, before it
writes anything. The add-account dialog of a browser talking to a 28.85 host shows the note before
the name field. The agent object is not strict, so an older browser ignores the field, and the
host refuses the second account all the same. Remote leases read it like the rest of the list.
The same release adds the agent id `antigravity` (Antigravity CLI), the first agent to send the
field. Agent ids were always open strings in `GET /api/agents` and in every `agent_type`, so an
older browser parses it and shows the agent with its fallback person icon. No runtime, database
or remote-framing version changes.

Application **28.84** (K22) adds an optional `account_import` object to each agent of
`GET /api/agents`. A daemon sends it only for an agent whose accounts can be made by copying an
existing config directory in (`import_dir` on `POST /api/accounts`), with an optional `example`
folder that agent usually uses (`~/.claude` for Claude Code). The add-account dialog of a browser
talking to a 28.84 host shows the folder field only for such an agent, with that example. An older
host omits the object for every agent, so the browser keeps the field without an example there,
and the host still refuses an import it cannot do (`import_unsupported`). The agent object is not
strict, so an older browser ignores the field. Remote leases read it like the rest of the list: it
names a folder convention, not account content. No runtime, database or remote-framing version
changes.

Application **28.83** (K21) adds the login watch. The `account` message gains an optional
`login_state` (`signed_in` or `refused`), sent when the daemon has verified how a login ended, so
the login dialog can say "Signed in" and close by itself. It follows the plain flag change message,
which still carries the change on its own. `POST /api/accounts/:id/login/close` tells the daemon
that the login dialog closed by its X, Escape or a click outside. It checks the sign-in at once and
answers `{logged_in, login_state, running}`. `POST /api/accounts/verify {profile_id}` starts a
background re-check of the profile's accounts and answers 202 `{checking}`. Both routes are
local/SSH only: profile access and the connector deny them to remote leases, and both drop
`account` messages that carry `login_state`. The message is a loose object, so an older browser
ignores the field. An older daemon has neither route, and a browser asks them only of a 28.83 host.
No runtime, database or remote-framing version changes.

Application **28.82** (K18) changes what `agent_usage` counts in
`GET /api/accounts/:id/usage` and adds an optional `agent_usage_shared` beside it, with the
same totals. Every account of a profile reads the shared conversation store, so the daemon now
credits each counted turn to the account that answered it, from its record of which account's
runtime owner held the conversation at the turn's time. `agent_usage` holds the turns this
account answered. `agent_usage_shared` holds the turns it may have answered, or another account
of the profile, where Puddle cannot tell which, such as a turn no owner held at its time. It is
counted for the accounts that held its conversation (every account reading it, for a conversation
no owner held) and in no account's `agent_usage`. An account that is the only account of its
agent in the profile has no shared turns. A conversation Puddle started that only one account ran
counts as before. The reply is a loose object, so an older browser keeps reading `agent_usage`,
now without the shared turns, and ignores the new field. An older daemon sends no
`agent_usage_shared` and counts every conversation an account reads as its own. No runtime,
database or remote-framing version changes.

Application **28.81** (K19) adds an optional `limit_model` to transcript error entries and to
the tail's `last_error` (`limitModelSchema`: a plain name of at most 32 characters such as
`Fable`). The agent's adapter sets it on a `rate_limit` entry whose text names the model the
limit is for ("You've reached your Fable limit"), and the tail copies it. An entry for an account
limit, a limit the adapter cannot place, any other error or an older host has no field. Both
schemas are plain objects that strip unknown keys, so an older browser drops the field and shows
"Usage limit reached" as before. It also adds the local/SSH route
`GET /api/sessions/:id/continue-capacity` (`continueCapacityQuerySchema`,
`continueCapacitySchema`) for the chat's limit banner: `{model, accounts: [{account_id,
remaining_percentage}]}` for every other account of the session's profile and agent, at most 64. `model` names the model whose usage windows counted, null when every window did.
`remaining_percentage` is null when the capacity is not known. The only query key is the
optional `limit_model` of the limit the chat shows, refused when repeated or not a plain name.
The reply is strict and new, so no older client reads it. An older daemon answers 404, so a
client asks only a host on 28.81 or later. Profile access and the connector refuse
the route to remote leases. Automatic continue reads the limit's model once per limit from the
same tail and passes it to the held limit notification, whose body then starts "Fable limit
reached." instead of "Usage limit reached." No runtime, database or remote-framing version
changes.

Application **28.80** adds an optional `account_id` query to
`GET /api/sessions/:id/migrate/preflight` (`migrationPreflightQuerySchema`) and an optional
`folder_trust` (`trusted`, `carried` or `asks`) to its reply (`migrationPreflightSchema`). The
reply carries the field only when the request named a target account of the session's profile
and agent, and the agent has a folder trust question (Claude Code). A client that names no
account, which every older client is, never receives it, so their strict reply schema still
parses. An older daemon ignores the query and sends no field, and the web then says nothing
about the question. `folder_trust` is not part of the fingerprint. The switch itself now records
the source account's acceptance of the session's folder in an idle target before the resume, and
automatic continue never picks a target that would ask (SPEC §5, "Folder trust"). Neither
changes a request, reply or event shape. No runtime, database or remote-framing version changes.

Application **28.79** changes what `POST /api/sessions/:id/migrate` does, not its shapes (K15). A
switch by hand also sends the profile's continue message when the last entry on the active chain
of the newest transcript page is a tool call with no result after it, or a reply whose
`stop_reason` is `tool_use` (`lastTurnState` answers `in_flight`), whatever the session's status
says, and when the page cannot say while the session's status is `running` and its owner does
not report its turn control idle. The switch stops that turn and continues it on the other
account. Any other reply still sends nothing, even while the status reads `running`. Before
28.79 a running turn and a tool call with no result sent nothing. The message is checked before
anything stops with the same codes as before. `LastTurnState` is a TypeScript type and never on
the wire. No request, reply or event schema changes. The minor exists so a web client can tell,
before the owner confirms, that the switch will continue a running turn: the web gates the
dialog's wording on `RUNNING_CONTINUE_FEATURE` (`workspace/sessions/migration/continue-line.ts`),
and says for an older host that the running turn is stopped and nothing is sent. No runtime,
database or remote-framing version changes.

Application **28.78** adds an optional `continue_sha256` to the `resumed` marker of
`transcriptEventSchema`, the lowercase SHA-256 hex digest of the trimmed continue message, never
its text. Only the explicit Resume that sends the continue message a failed switch kept sets it.
The daemon records `resumed` after that launch, before Claude writes the message, so the chat
folds the first user record after the marker into it, as it does for the account switch marker.
An ordinary Resume carries none, so a message the owner types after it still shows as his. The
digest travels only on the transcript page, which the connector does not allow and which a
remote lease never reads, so no phone receives it. Every reader of the page parses the event
with a plain `z.object` that strips unknown keys: an older page reads the marker without the
field and shows the message as a bubble, as before, and a newer page reads its absence from an
older daemon the same way. The connector policy and profile filter need no change. No runtime,
database or remote-framing version changes.

Application **28.77** adds three optional fields for an account switch that should look as if it
never happened. `sessionSchema` and the WS `status` message gain `account_switching`, a session
status: present only while a switch by hand or by automatic continue runs, from its decision
until the new owner is bound, and set to the status the session showed at that decision. The
daemon keeps it in memory only, so a restart never leaves it set. A switch announces the start
and the end with `status` messages, which pass the profile filter like any status message, and
ends with `sessions-changed`. The account switch marker of `transcriptEventSchema` gains
`continue_sha256`, the lowercase SHA-256 hex digest of the trimmed continue message, never its
text. The daemon records the `migrated` event before the target's launch, and records
`migration_withdrawn` naming it when the session goes back to its account, which the
transcript page leaves out with the marker it names. Every parser of these shapes is a plain
`z.object` that strips unknown keys, so an older web client or CLI never receives a value its
schema refuses, and a newer web client reads their absence from an older daemon as no switch in
progress and no digest, showing the chat as before. A connector before 28.77 strips the status
field on the way to a phone. The WS `notice` of a limit automatic continue refused or failed to move gains
`auto_continue_reason` (at most 500 characters), the reason without the notice's advice, which
the chat's limit banner shows. The limit notification is held while automatic continue decides,
which changes what the notifier sends, not its shapes. The connector policy and profile filter
need no change. No runtime, database or remote-framing version changes.

Application **28.76** changes what `POST /api/sessions/:id/migrate` does, not its shapes. A
switch by hand now sends the profile's continue message (`autoContinueTemplate`, "Continue." by
default) as the resumed agent's first message when the newest transcript page's last entry on
the active chain is a user message, a tool result or an API error row (`lastTurnState`), or, when
the page cannot say, when the session shows a limit from the owner's hook or status row or holds
a continue message a failed switch kept. A running turn or a turn that finished cleanly sends
nothing. When the page cannot say, including a transcript that cannot be read within two
seconds, a plain screen match or no open limit and no kept message sends nothing. The web
dialog shows no line when the page cannot say, so in that case it does not tell the owner
beforehand that a hook or status-row limit will send the message.
The message is checked before anything stops with the codes automatic continue already answers
(`400 invalid_continue_prompt`, `400 prompt_too_long`, `409 migration_unsupported`). No request,
reply or event schema changes. The minor exists so a web client can tell, before the owner
confirms, whether the switch will continue the interrupted turn: a host before 28.76 never sends
the message on this route. The web gates the dialog's line on `MANUAL_CONTINUE_FEATURE`
(`workspace/sessions/migration/continue-line.ts`). No runtime, database or remote-framing version
changes.

Application **28.75** adds an optional `supervisor_left` boolean to `frontendStatusSchema`
(`GET /frontend/status`). A CLI sets it, beside `stopped_on_request`, when its last Shut down
proved a Windows daemon stopped but not the exit of the home's resident supervisor, and clears
it when Puddle runs again. The web reads it from the status read a dropped socket already makes,
so every window and every reload can say the supervisor did not exit. The status object is not
strict, so an older page drops the field, and only the web assets a CLI serves read it.
`frontendShutdownReviewSchema` gains an optional `connector_kept: true`, sent with `windows` only
when the connector is `running` but another process serves it, so Shut down leaves it running
and the dialog says so. That review is strict, so a page loaded from a 28.74 build would refuse a
review carrying the field. 28.74 was never released and no released page requests a Windows
review, and the field is sent only in that one case. A development page from such a build must
be reloaded by hand. No runtime, database or remote-framing version changes.

Application **28.74** adds the shapes for Shut down on a native Windows host (shut down
P5). `frontendDaemonStopSchema` gains `windows`, and `frontendShutdownReviewSchema` gains an
optional `windows_start`, `sign_in` or `launch`: what starts Puddle again once the home's
resident supervisor has exited. Both travel only between a CLI and the web assets that CLI
serves. A page loaded from a 28.67 to 28.73 development build on the same port would reject
`windows` with its strict enum, but those minors were never released, so no released bundle
parses either value, and a page from such a build must be reloaded by hand. (Corrected
2026-12-08: this said no older peer parses them.) The selected helper's private output gains the
supervisor values `windows_task` and `windows_detached`, the action `stop-supervisor` and a
bound of four actions. Only the CLI parses it, and a CLI older than 28.74 never runs the
helper's shut down verbs on a Windows host, while a POSIX helper never sends the new values.
The daemon's own review (`hostShutdownReviewSchema`, sent over host control) does not change:
a CLI from 28.67 parses it with a strict enum, so a Windows daemon still reports its
supervisor as `unknown` there. The supervisor's pipe contract does not change either. A
client checks `WINDOWS_SHUTDOWN_FEATURE` (28.74) against the selected release before it runs
the Windows verbs. On Windows, `stop-supervisor` in any state but `finished` means the supervisor
is not proven gone, so the stop is incomplete even with the daemon stopped. A refused check
before its send leaves it `planned`. A finished `stop-connector` with an unfinished
`stop-supervisor` leaves remote access off until that supervisor next starts. No runtime,
database or remote-framing version changes.

The entry 28.73 carried the number 28.58 on the chat-mode branch before the two lines of
work were joined, and no release was published with it.

Application **28.73** adds `view=list` to `GET /api/repos/:id/worktrees` (roadmap
responsiveness L5). `repoWorktreesQuerySchema` allows only `view: 'list'`, and any other value
or a repeated key is 400 `invalid_request`. Other query keys are still ignored. The reply is
`repoWorktreeListResponseSchema`, `{worktrees}` with each entry's `path`, `branch` and
`is_primary` and no `dirty` or `local_only`, read from one `git worktree list`. Without the
parameter the reply is unchanged. A client checks `REPO_WORKTREE_LIST_FEATURE` (28.73) with
`supportsApplicationFeature` before sending it. An older host ignores the parameter and sends
the full reply, which the list schema also reads. The view is local/SSH only: the connector has
no `view` key for the route and profile access refuses it, so a remote client sends no parameter.
No runtime, database or remote-framing version changes.

The five Windows entries 28.68 to 28.72 below carried the numbers 28.37 to 28.41 on
the windows-native branch before the two lines of work were joined, and no release
was published with them.

Application **28.72: proven host control and shutdown.** Any local user can serve a named
pipe whose name it has seen, so a Windows client now proves the daemon's private host
control pipe before it trusts a reply. The host control request `open` gains an optional
`challenge` (64 lower-case hex characters), and a new request `{t:'shutdown', challenge?}`
asks the daemon to stop gracefully. The replies `authority`, `inspection` and `error` gain
an optional `proof`, and a new reply `{t:'shutting_down', proof?}` accepts a shutdown. A
daemon answers a challenged request with `proof`, the home's `ipcProof` for scope `host`.
A Windows client (CLI, connector and the daemon's own update verification) sends the
challenge and refuses any reply without a valid proof, sending nothing more on that
connection. POSIX clients send no challenge, so their frames are byte for byte unchanged,
and a POSIX daemon answers `shutdown` with `invalid_control`. A Windows daemon accepts
`shutdown` only once it is ready (otherwise it answers `error` `unavailable` with the
proof), ends the connection with `shutting_down`, revokes its control generation, stops as
SIGTERM would (runtime owners keep running) and exits 0. Its control pipe closes only after
SQLite has closed, because on Windows that pipe is the home's single-instance lock. A
Windows daemon that finds the pipe already served exits 75. Clients send `shutdown` only
to a Windows daemon at 28.72 or later (`HOST_SHUTDOWN_INTRODUCED`). The frontend launcher
pipe is private to one machine and changes without a bump of its own: a Windows client
first sends `{t:'challenge', challenge}` and the launcher answers `{t:'proven', proof}` for
scope `launcher-pipe:<path>`. The client releases its stored secret only after that proof.
A new launcher request `{t:'shutdown', secret?}` is answered `{t:'stopping'}` by a Windows
frontend and closes the connection elsewhere. No error codes are added. Runtime protocol
1.3, remote framing and database versions are unchanged.

Application **28.71** adds two Windows-only refusals. A move across volumes first proves
its source can go by renaming it to a sibling probe name and back; when renaming it back
fails (another programme kept the probe name for about ten seconds, or a new entry appeared
under the original name, which is never replaced), `POST /api/worktrees/:sid/transfer`
answers the new code `source_stranded` (409, `details: { cause, probe }`, where `probe` is
the absolute native path the source is now under and `cause` the failing error code, `EEXIST`
for a recreated name). Nothing has been copied; the message names the probe path so the user
can rename it back. `POST /api/accounts` now also answers the existing `path_busy` (409, the
same `details: { cause }`) when a directory left by a deleted account (one no account row
names any longer, compared without case or separator differences) is in the new account's
place and still cannot be removed; such a leftover is otherwise removed before the account
is created, so the label no longer answers `account_exists` for an account that does not
exist. A directory a row still names keeps answering `account_exists`. POSIX daemons are
unchanged. Clients show the codes as they show any other error. No runtime, database or
remote-framing version changes.

Application **28.70** adds the host platform and the Windows file routes. `GET /api/host`
gains an optional `platform` (the daemon's `process.platform`, such as `win32`, `linux` or
`darwin`) and, on Windows hosts only, `osBuild` (the Windows build number, the third part of
`os.release()`). An absent `platform` means an older daemon, which is a POSIX host. On a
Windows daemon every absolute host path a route answers with is native and canonical (`C:\x`,
an upper-case drive letter, `\` separators, the case the filesystem stores), the `home` of
`GET /api/host` included, and every root-relative path keeps `/` separators, as on POSIX. The
worktree file routes accept either separator in a relative path there, a bare drive (`C:`) as
`?root=` for its drive root, and `~\` as well as `~/`. They answer a path in the case Windows
stores it (`GET /resolve`, and `PUT /file`'s `path`), and refuse `/x`, `\x` and `C:x` as
roots (`invalid_root`), as they already refuse every non-absolute root. `GET /resolve`
answers 404 for a UNC or device path (`\\server\share`, `\\?\`, `\\.\`) outside the session's
own tree without opening it. Three error codes are added, sent only by Windows daemons:
`invalid_name` (400) when a path about to be created (create, save, rename, copy and transfer
destinations, uploads) has a segment Windows cannot store (a reserved device name such as
`CON`, one of `<>:"|?*` or a control character, or a trailing dot or space), and when an
account label cannot name a directory there (`POST /api/accounts` and `PATCH
/api/accounts/:id`, while a label that differs from another of the same agent and profile only
in case, or whose directory is still held by a renamed account, answers the existing 409
`account_exists`). The code was already sent by the profile routes for untitled drafts.
`path_busy` (409, `details: { cause }` with `EBUSY`, `EPERM` or `EACCES`) when a rename,
delete or move fails because another programme holds the entry or something inside it open,
or because access is denied (Windows reports both as `EPERM`). `source_not_removed` (409, the
same `details`) when a move across volumes copied everything but could not remove its source,
so the move is not one to retry. A drive root's listing includes entries the system holds
open (`pagefile.sys`) without a size, and a directory download leaves them out. POSIX daemons
send `platform` and are otherwise unchanged. Clients feature-detect `platform` and show the
new codes as they show any other error. No runtime, database or remote-framing version
changes.

Application **28.69** adds two git refusals, sent only by Windows daemons. The error code
`unsafe_repository` (400) answers `POST /api/repos` and the source-control mutation routes
under `/api/worktrees/:sid/git-*` when git refuses a repository through its `safe.directory`
ownership check (common there for a repository on another drive, a share, or one created by
an elevated process). It is recognised by the untranslated config key `safe.directory` in
git's message, and the message is git's own, including the `git config --global --add
safe.directory` command that trusts the repository. Those requests answered
`not_a_git_repo` (400) and `git_failed` (409) before. `worktree_busy` (409) on
`DELETE /api/repos/:id/worktrees` gains `details: { cause: 'open_handle' }` when another
programme holds a file, a watch or a working directory inside the worktree: the daemon proves
the tree can go before git deletes anything, so the worktree is left registered and intact.
The existing refusal for a running session keeps no details. POSIX daemons never send either.
Clients show the message as they show any other error. No runtime, database or
remote-framing version changes.

Application **28.68** adds the error code `prompt_too_long` (400) to `POST /api/sessions`
and `POST /api/sessions/:id/handoff`, sent only by Windows daemons. An interactive agent
there receives its first prompt as one command-line argument, and Windows caps a command
line at 32,767 characters, so the daemon measures the prompt after the launch text it may
get (the profile's onboarding preamble with the repository's notes, or its concurrency
note for a joined worktree), quoted as the command line quotes it, against a budget of
24,000 characters. A longer one is refused before any worktree, session row or launch
intent exists, and the message names the budget and how far it is exceeded. Headless agents
receive their prompt on standard input and are not measured. A Windows hand-off composes
its briefing to fit the same budget (the transcript tail shrinks, and the commit and
working-tree sections keep their first 4,000 characters each), so a hand-off is refused
only when the profile's concurrency note leaves too little room even with no transcript.
POSIX daemons never send the
code and compose prompts as before. Clients show the message as they show any other error.
No runtime, database or remote-framing version changes.

Private agent/terminal runtime protocol **1.3** adds three additive messages for
Windows runtime owners. The request `challenge` (`{t, id, challenge}`, 64 lower-case
hex characters) is sent only by Windows clients, only as the first frame of a
connection, and the owner answers `proven` (`{t, id, proof}`) with the home's
`ipcProof` for scope `runtime:<id>`. The client checks the proof before it sends
`hello` with the launch secret, and closes the connection without sending anything
else when the proof is missing or wrong. A POSIX owner answers `challenge` with
`invalid_request`, and POSIX clients keep `hello` as their first frame, so a 1.3
POSIX client still adopts a running 1.2 owner. The request `shutdown`
(`{t, id, runtime_id, incarnation, secret}`) stops the owner gracefully, as
SIGTERM does. Its authority is the launch secret and identity alone, before or
after `hello`, it binds no controller and carries no sequence, and a repeat while
stopping answers `ok`. One that arrives while the owner is still starting is
answered `ok` at once and takes effect when start-up succeeds; if start-up fails,
the owner has already stopped. In this release only Windows code sends it. 1.3 also
widens the host path rule (`runtimeHostPathSchema`, used by `canonical_worktree_path`,
command and lifecycle `cwd`, retained `cwd` events, provider `config_dir` and the helper
inventory's `node_path`) on Windows hosts only: there a host path is a drive path
(`C:\x`, either separator) or a UNC path with a server and a share, and `/x`, `\x`,
`C:`, `C:x`, device paths (`\\?\`, `\\.\`) and relative paths are refused. Off Windows
the rule is unchanged (`/`-rooted, no NUL), so a POSIX owner refuses every Windows path.
The rule follows the platform the record is parsed on. 1.3 also adds the owner
supervision kind `windows` to the private `supervisor.json` record
(`runtimeSupervisorSchema.kind`), for an owner the resident Windows supervisor
parents (its private pipe is described under "Private Windows supervisor pipe" below).
Its name keeps the `.process` suffix that any kind other than systemd or
launchd takes, and its domain is null. Nothing records that kind yet: the daemon's dispatch and
removal through the supervisor arrive later, and until then a `windows` record is
refused for dispatch, and its removal is never taken as proven. Compatibility
still compares the major version only. No new error codes. Application 28.36,
remote framing and database versions are unchanged.

Application **28.67** adds the reviewed host Shut down (roadmap shutdown P1). All of its
wire shapes are in `api/connection/host-shutdown.ts`. Private host control gains
`{t:'host-shutdown', request_id, command}` and `{t:'host-shutdown-result', request_id,
result}`. `command` is one of `review`, `stop-sessions` (`review_id`, `fingerprint`,
`attempt_id` and `consented`, the exact working session ids the owner was shown),
`status`, `services-stopping` and `abandon`, each strict. `result` is a review, an attempt
(`attempt_id`, `phase` and one outcome per owner) or an error with `code` `rejected`,
`unavailable`, `failed`, `busy` or `changed`. The daemon admits it only on a host-wide
local/SSH channel, as it does `host-update`: a profile-scoped or remote maintenance channel
is answered `rejected`, and the action is not part of `hostMaintenanceCommandSchema`. An
accepted `stop-sessions`, `services-stopping` or `abandon` keeps its reply when the
channel's lease lapses after acceptance, since the attempt exists by then. Reads are
withheld as for updates. The review never carries paths, PIDs or service definitions.
`frontendStatusSchema` gains optional `stopped_on_request`, `daemon_stop` (`service`,
`attached` or `unsupported`) and `connector_restore` (`restored` or `failed`, what the start that
launched the frontend did with a connector a shut down stopped), and `frontendStatusQuerySchema` allows `probe=1`. The
frontend route `/frontend/shutdown` uses `frontendShutdownReviewSchema`,
`frontendShutdownQuerySchema`, `frontendShutdownRequestSchema`,
`frontendShutdownAcceptedSchema` and `frontendShutdownProgressSchema`. `POST /frontend/shutdown` takes `frontendShutdownPostSchema`, either the request or the strict `frontendShutdownAbandonSchema` (`{abandon: attempt_id}`). After `services-stopping`, the daemon accepts `abandon` only on the attempt's own channel and answers `rejected` elsewhere. The progress has optional `connector_restore: 'pending'` when the daemon was not proven stopped and the connector the attempt stopped is still stopped.
`hostShutdownServicesResultSchema` (from `--inspect-shutdown` and `--stop-services`) and
`hostShutdownRestoreResultSchema` (from `--start-daemon`) are the host helper's private
output and never reach a browser. Two WS server messages, `{t:'host-stopping', attempt_id}` and
`{t:'host-stopping-cancelled', attempt_id}`, are host-wide like `host-updates-changed`,
and the daemon's profile filter drops them for remote leases. A client checks
`HOST_SHUTDOWN_FEATURE` (28.67) with `supportsApplicationFeature` before any of it.
`HostControlClient.hostShutdown` refuses an older host, a profile channel and an
update-only channel before sending. An older client ignores the new optional fields and
WS types. Shut down P4 adds, inside the unreleased 28.67, `detached` to
`frontendDaemonStopSchema` for a daemon started by an installer `nohup` marker, and the strict
command `exit-daemon` (`attempt_id`). The daemon accepts it once, on the attempt's own
channel after `services-stopping`, only when the marker is `nohup` and `puddled.pid` and
`runtime.json` both name its own pid. It replies before running the SIGTERM close. No
runtime, database or remote-framing version changes.

Application **28.66** makes `GET /api/accounts/:id/usage` answer at once (roadmap
responsiveness L2). The reply comes from what the daemon last read, and gains three optional
fields that say how old it is. `agent_usage_at` is when the token totals were summed, null
before the first scan has ended. `subscription.captured_at` is when the agent was asked for its
windows. `subscription_state` is `current`, `refreshing` or `unavailable`, present only for a
logged-in account of an agent that reports windows. It is `current` only while the windows are
within their time to live. Older windows that no read could replace are `unavailable`, and
still sent with their `captured_at`. A stale value starts one background read
per account. When it ends with something new, the daemon sends the existing `account` WS
message for that account, with its unchanged `logged_in`, and the next read carries the
result. A client reads the account's usage again on that message. A failed read is kept five
minutes. An older daemon omits the fields and waits for the agent, and an older client ignores
them. Remote leases cannot read the route: the connector has no row for it and profile access
refuses it. No runtime, database or remote-framing version changes.

Application **28.65** adds chat projects (chat mode C30). `projectSchema` gains `kind`,
`code` or `chat`, defaulting to `code`, so a reply from an older daemon reads as a code
project. The local/SSH route `POST /api/projects/chat` takes
`createChatProjectRequestSchema`, `{profile_id, name, parent?, abbrev?, colour?}`, strict,
with a name of 1 to 100 characters and no control characters. It answers 201 with the
project. Without `parent` the folder goes under the profile setting `chatProjectsRoot`
(default `~/puddle-chats`), which is created when missing, and an explicit `parent` must
already exist. Refusals: 400 `invalid_parent` (not absolute or `~/`), 400 `parent_missing`,
400 `chat_folder_forbidden` (inside the Puddle home, an account folder or any `.claude`
folder), 409 `project_exists` and 409 `chat_folder_exists`, each before anything is
written. The profile settings object gains the optional string `chatProjectsRoot`, and
`PATCH /api/profiles/:id/settings` refuses an unusable one with 400
`invalid_chat_projects_root` (`chatProjectsRootRefusal`). `POST /api/sessions` answers 400
`chat_project_shared` for a separate branch, a separate directory, a `branch`, a
`join_worktree` other than the folder or a `base_branch` other than the folder's own branch in
a chat project, terminals included, and 409 `chat_folder_off_branch` when the folder is on no
branch. In a chat project an attachment reply carries no `uploads_tracked`, since
`uploads/` is not excluded there. Remote leases cannot create chat projects or change the
setting: the connector has no row for the route, and profile access refuses both. Database
migration 056 adds `projects.kind`. No runtime or remote-framing version changes.

Application **28.64** adds the local/SSH route `GET` and `PUT
/api/sessions/:id/agent-settings` (chat mode C29). The `GET` reply and the `PUT` reply are
`agentSettingsSchema`, `{model, effort, choose, launch_options?}`, where `choose` is
`available`, `agent_unsupported` or `runtime_outdated` and the catalogue is present only for
an agent session whose adapter has one. The `PUT` body is `agentSettingsRequestSchema`,
`{model, effort}` with both keys required and null for the agent's default, strict. It stores
the choice and never touches the agent. Refusals: 400 `launch_options_unsupported` for a
session without an agent or a choice on an agent without a catalogue, 409
`launch_options_unsupported` for a choice while the selected runtime release lacks
`launchOptions: 1`. Clearing both is always accepted for an agent session. A client must
check for 28.64 before calling it, since an older daemon answers 404. Remote leases cannot
reach it: the remote framing carries no `PUT`, the connector table has no row for the path,
and profile access refuses both methods until C33. No database, runtime or remote-framing
version changes.

Application **28.63** adds a session's model and effort (chat mode C28). `sessionSchema`
gains optional nullable `agent_model` and `agent_effort`, and `createSessionRequestSchema`
gains optional `model` and `effort`. A model is a name or alias of at most 100 letters,
digits, dots, underscores, brackets and hyphens that starts with a letter or digit. An
effort is `low`, `medium`, `high`, `xhigh` or `max`. Null or absent means the
agent's own default. `agentTypeSchema` (`GET /api/agents`) gains optional
`launch_options`, `{models: [{value, label}], efforts}`, for an agent whose launches carry
them. Creation refuses a choice with 400 `launch_options_unsupported` for a terminal or an
agent without a catalogue, and with 409 `launch_options_unsupported` when the selected
runtime release does not declare `launchOptions: 1` (below), before anything is created.
The daemon passes the stored choice on every launch and resume, a migration included, and
a new placement from an in-agent switch inherits it. An older daemon strips both creation
fields and launches with the default. Remote leases cannot set them: the connector refuses
a creation body carrying either key, and profile access refuses it again until C33. Remote
reads of the lease's own sessions and of `GET /api/agents` keep the fields, which name
settings, not conversation content. No remote-framing version change. Migration 055 adds
the two columns. A migration whose resumed launch ends before its first `waiting_input`
clears the choice, resumes once more without it and records the session event
`launch_options_reset` with `{account_id, model, effort}`. Event types are open strings,
so that event needs no version change.

Unversioned, on 28.63 and runtime 1.2 (chat mode C28): the provider launch gains optional
`model` and `effort` with the same rules, and an owner that passes them to its agent sets
`launch_options: 1` in its agent state. An older owner strips both without an error, which
is why the daemon reads the selected runtime release's own metadata before storing a
choice: a new passive file `RUNTIME_AGENT_CAPABILITIES.json`, `{format: 1, version,
protocol, launchOptions?: 1}`, written by `puddler --agent-capabilities`. Its schema is open
to later fields. `RUNTIME_CAPABILITIES.json` keeps its closed schema, since an older daemon
that selects a newer runtime must still read it. A missing, unreadable or mismatched file
reads as unsupported. No runtime protocol bump, following the limit entry above.

Application **28.62** adds chat attachments (chat mode C26). `pasteImageRequestSchema`
gains an optional `destination`, `pastes` (the default, `.puddle/pastes/`) or `uploads`.
`POST /api/worktrees/:sid/upload` accepts `?destination=uploads`, which needs a session and
refuses `dir` and `root` with 400 `invalid_destination`. In that mode the files land flat in
the worktree's own `uploads/` under sanitised names (`ATTACHMENT_LIMITS`, at most 120 bytes),
are never overwritten (`report-2.pdf`, 409 `upload_name_taken` after 1,000 tries) and are
capped at 64 MiB per file, 128 MiB and 20 files per request (413). A link or file named
`uploads` is 409 `uploads_not_a_directory`. Both replies gain an optional `uploads_tracked`,
present only in that mode, true when the repository tracks files under `uploads/` so the
folder was not git-excluded. A client must check for 28.62 before naming a destination. An
older daemon strips `destination` from a paste and writes into `.puddle/pastes/`, and
ignores the query on an upload, which would then write into the worktree root and
overwrite a same-named file. Remote leases cannot use it: the connector refuses any paste
body carrying `destination`, profile access refuses it again, and the multipart upload
route stays outside the remote table until C33. No database or remote-framing version
changes.

Application **28.61** adds the local/SSH route `POST /api/sessions/:id/prompt/answer`
(chat mode C24). The body is `promptAnswerRequestSchema`, `{prompt_id, choice}` with
`choice` `approve` or `deny` and no other key. The reply is `{sent: true}` once the runtime
owner has typed the answer. Every refusal is the usual `{error: {code, message}}` with fixed
wording. 409 `prompt_changed`, `prompt_not_on_screen`, `prompt_unchecked` and
`prompt_unsupported` typed nothing. 502 `prompt_uncertain` means the answer may or may not
have reached the terminal, and it was not sent again. A client never retries an answer. A
client sends it only to a 28.61 host and only for the `pending_prompt` the session shows.
Remote leases cannot use it: profile access and the connector both refuse the route until
C33. No database or remote-framing version changes.

Application **28.60** adds an optional `pending_prompt` field to session rows
(`sessionSchema`) and the WS server message `agent-prompt` (chat mode C23). The field is
`sessionPromptSchema`: `{id, opened_at, kind, tool_name?, input_sha256?, input_bytes?,
preview}`, the owner's prompt without its segment and screen fingerprint. It is computed on
read from daemon memory, never stored. Null means the runtime owner serving the placement
reports prompts and none is open. Absent means nothing is known: the owner does not report
prompts, no live owner serves the placement, the session is archived or not an agent, a stop
was requested, or the daemon is older. `agent-prompt` carries `session` and the same optional
`pending_prompt`, sent to status subscribers when the value changes. A kind this parser does
not know reads as `notice`. An older client strips the field and ignores the message. Remote
leases receive neither: profile access drops the message and strips the field from session
rows until C33, and the connector drops the message as well. No runtime, database or
remote-framing version changes.

Application **28.59** adds an optional `agent` query parameter to the local/SSH transcript route
`GET /api/sessions/:id/transcript` (`transcriptPageQuerySchema`). With it the page is a
subagent's own conversation instead of the session's, named by the id the launching call's
result carries (`tool_result.agent_id`, 1 to 64 lowercase hex characters,
`transcriptAgentIdSchema`). `before`, `after` and `limit` work as before, and a cursor made for
another conversation is 400 `transcript_cursor_invalid`. A subagent page carries no placement
events and no conflict copies. A subagent with no file, or a file whose real path leaves the
transcript's own subagent folder, is 404 `transcript_unavailable`. A daemon before 28.59
refuses the key as 400 `transcript_invalid_request`, so a client sends it only to a 28.59 host.
Local/SSH only: the connector and profile access refuse the route with or without it. The page
schema does not change. No runtime, database or remote-framing version changes.

Application **28.58** adds an optional `gap` boolean to `tool_result` transcript entries. It is
true when text between `head` and `tail` was left out and false when the two meet, so a client
joins them with nothing between. Before it, a client compared the kept bytes with `total_bytes`,
which counts `\r\n` as written while `head` and `tail` show `\n`, so a whole result with Windows
line endings read as cut. An older daemon omits the field, and a client then keeps that
comparison. An older client strips it. Also on 28.58, before it was released, `command` entries
carry an optional `output_cut` and `compact_summary` markers an optional `detail_cut`, true when
`output_head` or `detail` is only the head of the text. Without them a client reads a text that
comes within three bytes of its bound as cut. No runtime, database or remote-framing version
changes.

Application **28.57** adds live transcript hints for chat mode. The WS client may send
`{t: 'subscribe-transcript', session}` and `{t: 'unsubscribe-transcript', session}` (a session of
1 to 128 characters). The daemon then sends `{t: 'transcript-changed', session}` when complete
lines were appended, and `{t: 'transcript-reset', session, reason}` with `reason` one of
`truncated`, `replaced` or `missing` (`transcriptResetReasonSchema`) when what was read no longer
holds. The client pulls `after=<newer>` on a change and reloads the newest page on a reset. Hints
are coalesced to one per session per 100 ms per connection, and a connection holds at most 16
subscriptions (`TRANSCRIPT_SUBSCRIPTION_LIMIT`). The daemon answers each `subscribe-transcript`
once, in order: `{t: 'transcript-subscribed', session}` when it is followed (a repeat included), or
`{t: 'transcript-unavailable', session, reason}` with `reason` `busy` (the host's 64 followers or
the connection's 16 are taken) or `refused` (`transcriptUnavailableReasonSchema`). A refusal names
its session, so the client never shows it as a connection error, tries a `busy` one again later and
keeps its activity fallback for that chat. These two replies were added before 28.57 was released,
so they share its number. The roadmap's `newer` field on `transcript-changed` was left out: a client never knows byte offsets
and pulls from its own cursor. An older daemon answers both client messages with
`malformed message`, so a client sends them only to a 28.57 host. Local/SSH only: the connector
refuses both messages and the daemon refuses them for profile leases. No runtime, database or
remote-framing version changes.

Also on 28.57, which `events` an `after` page carries changed. A page that reaches the end now
holds the newest events with no lower bound, so a switch, migration or resume recorded since the
client's last page arrives even when it is older than the new lines or comes with none. The
client drops events older than its window and merges duplicates by `id`. The shape is unchanged.
A client that does not filter would draw such an event at the top of its window, at its own time.
This changed before 28.57 was released, so it shares its number: every released client speaks
28.36 or older and never reads transcript pages.

Application **28.56** adds three optional fields for chat mode. A terminal tab ref
(`tabRefSchema`, so also `ui_state` layout trees) may carry `view`, `chat` or `terminal`
(`terminalTabViewSchema`). It is not part of tab identity. An older daemon or desktop shell
strips it, and the tab reopens in the client's default view. The WS `attach` may observe:
`{t: 'attach', session, term, observe: true}` with no `cols` or `rows`. An attach must carry
either `observe: true` and no size or both `cols` and `rows`. The daemon never resizes the
PTY for an observer, and the observer answers device queries only when no sized viewer is
attached. An older daemon refuses an attach without a size, so a client sends one only to a
28.56 host. A `replay` may carry `cols` and `rows` together (`wsTerminalSizeSchema`), and the
daemon sends them on the replay that answers an observe attach when it knows the PTY's size.
Remote leases may observe, since observing is narrower than a sized attach. No runtime,
database or remote-framing version changes: the resize is skipped by the daemon's terminal
controller, not the owner.

Application **28.55** adds the local/SSH route `GET /api/sessions/:id/transcript`, which
answers with `transcriptPageSchema`: one page of the session's chat history with its entries
(the `transcriptEntrySchema` union, including `tool_call.subagent` and `tool_result.agent_id`),
`older` and `newer` cursors, `pending`, the leaf, the page's chain uuids, hidden counts by
label, newer record versions, `events` (`transcriptEventSchema`), the `tail`, the conflict
copy labels (`transcriptConflictLabelSchema`: 1 to 71 characters with no control characters,
in the adapter's own form) and `rebranch`. The query is `transcriptPageQuerySchema`: at most one of `before`
and `after` (opaque cursors of at most 1 KiB) and a decimal `limit` from 1 to 200. Any other
or repeated key is 400 `transcript_invalid_request`. Errors are 404 `transcript_unsupported`
(no transcript reader for the session), 404 `transcript_unavailable`, 409
`transcript_cursor_stale` (reload the newest page), 400 `transcript_cursor_invalid`, 503
`transcript_busy` and 404 `not_found` for an unknown session. Entries and the page are not
strict, so a newer daemon may add fields, and an entry of an unknown kind parses as `unknown`.
The reply is at most 256 KiB. An older daemon answers the route with a plain 404 and no error
code, so a client gates it on 28.55. The route is not in the remote allowlist. No
runtime, database or remote-framing version changes.

Application **28.54** adds two local/SSH routes. `GET /api/profiles/:id/parity?agent=<id>`
answers with `profileParitySchema`: per account of that agent in the profile, `logged_in` and
`login_check` from a live login check that ignores API credentials in the daemon's environment,
run only after the transcript retention floor is confirmed, `retention_days`, `usage` (the
`/usage` windows with the time the probe ran, the fresh live report, `remaining_percentage` and
`source`), `config` with every shared config category as `{checked, items}` (names, states and
digests only), and `connectors` (`not_checked`). `POST /api/profiles/:id/parity/connectors?agent=<id>`
answers with `connectorsCheckResponseSchema`: per account a connectors state, the connector names
and the names another account has and this one lacks. Both carry `connectors_url`, null for an
agent without connectors. Every object is strict. A missing `agent` is 400, an unknown profile or
agent 404. An older daemon answers 404 on both routes, so a client gates them on 28.54. Neither is
in the remote allowlist. No runtime, database or remote-framing version changes.

Application **28.53** adds two profile settings. `autoContinue` (boolean, default false)
turns on auto-continue for the profile on this host. `autoContinueTemplate` (string,
optional) is the message a session moved by auto-continue receives. Absent means the
built-in `DEFAULT_AUTO_CONTINUE_TEMPLATE`, an empty string sends none. `PATCH
/api/profiles/:id/settings` answers 400 `invalid_continue_prompt` when the body sets an
`autoContinueTemplate` whose first non-blank character is `-`, and stores nothing. The
schema itself does not refuse such a value, so one an older daemon stored keeps the
profile readable. An older daemon keeps both keys as unknown settings and does nothing
with them, so a client gates the controls on 28.53. No runtime or remote-framing version
changes.

Application **28.52** adds the local/SSH route `GET /api/sessions/:id/migrate/preflight`,
answered with `migrationPreflightSchema`: `busy`, `processes` (at most 64 entries of
`{pid, term, command, kind, elapsed_seconds}`, `kind` one of `mcp` or `process`, commands
with credential-like values replaced by `[redacted]`, MCP entries reduced to the executable
name, cut to 200 characters), `omitted`, `reason` (`unsupported_platform`, `runtime_unavailable`,
`inspection_failed` or null, set exactly when `processes` is null) and a sha256
`fingerprint`. `POST /api/sessions/:id/migrate` accepts an optional `expected_preflight`
holding that fingerprint. The daemon recomputes it inside the stop review and answers 409
`migration_review_changed` without stopping anything when it differs. A body without the
field behaves as on 28.51. An older daemon answers 404 on the route and strips the field,
so a client gates both on 28.52. The route is not in the remote allowlist. No runtime,
database or remote-framing version changes.

Application **28.51** adds an optional `limit_reached_at` timestamp to sessions,
on the list and on the single-session GET. It is the time the runtime owner currently
serving the placement observed that the session's account reached its usage limit.
The daemon leaves it out when no limit is known, so a client reads absence and null
alike as no limit. Older daemons never send it, and older clients strip it. No runtime,
database or remote-framing version changes.

Application **28.50** adds digests to shared config reports and optional
expectations to adopt and reset. Each item may carry `account_sha256` and
`shared_sha256`, the lower-case hex sha256 each side holds after the pass. null
means that side has no file. A side Puddle does not read (a symlink, directory or
oversized entry) leaves its key out, as does an older daemon. The adopt and reset
bodies accept optional `expected_account_sha256` and `expected_shared_sha256`, the
digests the owner reviewed, with null for a side that had no file. When a side no
longer holds its expected digest the action answers 409 `shared_item_changed` and
writes nothing. A key left out is not checked, so older clients keep the 28.49
behaviour. Digests only, never content. No runtime, database or remote-framing
version changes.

Application **28.49** adds three local/SSH routes for shared profile config.
`POST /api/profiles/:id/shared-config/apply` applies the shared folder to every
account of the profile. `POST .../adopt` and `POST .../reset` take
`{account_id, category, name}` for one item of one account of that profile. Adopt
copies the account's item into the shared folder and then applies. Reset overwrites
the account's item with the shared version. Each replies with
`sharedConfigApplyResponseSchema`, `{accounts: [{account_id, agent_type, items:
[{category, name, state, changed}], error}]}`, which carries names and states only.
Its objects are strict, so a field holding file content fails to parse. Each route
answers 409 `shared_config_off` while `sharedAgentConfig` is off. Adopt and reset
answer 404 for an account of another profile or an item the agent does not manage,
and 409 `shared_item_absent`, `shared_item_conflict`, `shared_item_changed`,
`foreign_config_dir`, `corrupt_ledger` or `ledger_contended` when they refuse. A ledger
write that fails after a file was replaced is not a refusal. The connector does not
allow them. No runtime, database or remote-framing version changes.

Application **28.48** adds the profile setting `sharedAgentConfig`, a boolean that
defaults to `false`. When it turns on, the daemon seeds the profile's shared agent
folder and copies its files into every account of the profile.
`GET /api/profiles/:id/settings` now always returns it, and PATCH refuses a value
that is not a boolean with 400. Older clients ignore the key. No runtime, database or
remote-framing version changes.

Application **28.47** adds the profile setting `transcriptRetentionDays`, an
integer from 1 to 36500 that defaults to 3650. It is the floor Puddle applies to
each account's own transcript retention (Claude Code's `cleanupPeriodDays`).
`GET /api/profiles/:id/settings` now always returns it, and PATCH refuses a value
outside the range with 400. Older clients ignore the key. No runtime, database or
remote-framing version changes.

Application **28.46** adds an ephemeral per-daemon `X-Puddle-Instance` marker to rejected, originless `HEAD /api/version` requests with `X-Puddle-Forward-Probe: 1`. These credential-free probes still return 401, carry no host data and grant no access. The CLI checks that two trusted SSH paths reach the same process before using a separate bulk forward.

Application **28.45** advertises optional JPEG previews with `X-Puddle-Thumbnail: jpeg` on the first range of eligible large media. A separate `?thumbnail=1` GET with the exact source ETag in If-Match returns a JPEG or 204 if unavailable. Ordinary and legacy media reads are unchanged.

Application **28.44** adds a local/SSH `watch-worktrees` subscription replacing up to eight session ids per socket. `worktrees-watched` reports the admitted subset. Coalesced `worktree-changed` messages identify a session only. No file names or contents are sent. Older hosts retain polling.

Application **28.43** adds optional local/SSH `?overview=list` on session lists and project detail. Column names travel once per list. Native references, conversation ids, shell cwd and git details stay on the existing detail endpoints. `?overview=open` on project detail also includes the profile’s project list and settings. Older hosts return ordinary records and the relay keeps its existing projection.

Application **28.42** adds optional `attach.resume` for independent terminal viewers. An empty object requests support. `replay.checkpoint` is a random, single-use identifier. A later attach can present its `id`, the UTF-16 `offset` of parsed live output since that replay and the remaining `before` history cursor. Only `replay.continued: true` appends missing bytes to the same emulator. All other replays replace it. Older hosts ignore resume.

Application **28.41** adds SSH bridge opt-in `attach.pace` with `redraw`. A sampled output or redraw carries `frame`, acknowledged by the bridge with cumulative `received.frame`. A delta redraw may carry `splice: [prefix, suffix]` in UTF-16 units copied from the same attachment’s previous redraw around the new `data`. Older bridges retain the zlib path. Neither operation is available to profile leases.

Application **28.40** adds optional `pages` (1–4) on a history request. The host may return multiple adjacent logical pages in one response with one next cursor. Older hosts ignore the hint.

Application **28.39** adds two independent, optional terminal attach flags.
With `paged: true`, a `replay` may include a `before` UUID. The snapshot still
restores the visible screen, cursor and modes. The client can request older
normal-buffer rows with `{t:'history',session,term,before}`. The response has
the same stream, `id` equal to that one-use UUID, ANSI `data` ending at a
logical line boundary, and an optional next `before`. Each page precedes the
previous one. Tokens belong to one socket and attachment, and expire on
replacement or detach. Without a token the replay or history is complete.
Older clients omit the flag and older hosts ignore it.

Only the SSH frontend bridge asks for `redraw: true`. For live output a
`redraw` message with `delta: false` supplies ordinary output and seeds a
dictionary. With `delta: true`, `data` holds base64 zlib data. The input to
zlib is the UTF-8 JSON string encoding of the output text, capped at 64 KiB.
Its dictionary is the final 32 KiB of the preceding decoded redraw's JSON
string on that socket, always from the same attachment. Ordinary messages
leave the dictionary unchanged. The bridge emits ordinary `output` locally
and disconnects on invalid data. Profile leases cannot use either extension.
No runtime or encrypted relay protocol change is required.

Worktree media GETs accept an optional single closed byte range and return
206 with Content-Range and ETag. Subsequent ranges can send If-Match to
reject a changed file with 412. A full initial 200 remains supported.

Application **28.38** adds optional `last_prompt_at` to session responses,
stored by SQLite migration 054. The timestamp records an explicit launch
prompt or a submission observed at the main interactive terminal. It is
independent of process output and holds no prompt content. With migration 055,
the daemon can supply the timestamp of the latest user message observed in a
native transcript when the placement has no recorded timestamp. Null means
neither timestamp is available. Older clients ignore the field and older hosts
omit it. The existing sessions-changed event refreshes the list.

Application **28.37** adds local/SSH GET and PUT
`/api/profiles/:id/agents/:agent/command-flags/:scope`. Scope is `default` or a
numeric account id belonging to that profile and adapter. Both return `{flags: string}`;
PUT accepts the same shape. Blank text clears that scope. SQLite migration 053 stores
profile defaults and per-account additions. Runtime **1.3** accepts optional
`provider.command_args` in the private launch seed. Nonempty custom arguments
require a supporting selected runtime before dispatch. Existing owners remain compatible.

Application **28.36** adds optional private desktop notification-profile registration
and an optional `profileId` on notification claims. The renderer capability-detects
`setNotificationProfile`; older shells receive the original claim shape. Main binds
registration to the ready renderer generation and validates detached profile identity.
Only registered live windows in the event profile participate in scoped election.
No runtime, database or remote-framing version changes.

Application **28.35** adds read-only `GET /api/projects/catalogue?profile=<id>`.
It returns `{projects: [{project, repo_path, sessions: {total, running,
waiting_input, interrupted}}], project_order}`. Totals exclude archived sessions;
pending runtime status observations match the normal list. The daemon streams
only session id/project/status columns and performs no worktree inspection.
Remote profile leases force their own profile and reject foreign filters. The
connector explicitly allows only this GET and advertises
`remote_project_catalogue: true` in version metadata when its daemon supports it.
Clients require both capabilities remotely; old connectors/hosts keep the
progressive list fallback. No runtime/database/remote-framing version changes.

Application **28.34** adds optional `labels: { [nodeId]: string }` to huddle
`layout.json` and its inspection projection. Labels are trimmed, 1–200 characters,
and bounded by the existing node count. They are display names, independent of
stable node ids, component contracts, bindings and graph execution. The IDE gates
label edits on 28.34 and saves them through the existing layout buffer, conditional
file save and undo/conflict handling. Omitting the map retains existing names.
No runtime capability, database or ledger change is required; existing owners
continue to use unchanged executable definitions. Older hosts cannot accept the
new layout metadata, so clients must not write labels to them.

Application **28.33** adds local/SSH `POST
/api/huddle/:profile/sessions/:sid/history/input` with `{owner, execution_id}`.
The reply is `{source: "retained-trigger", observed_at, owner, event}`. Its
explicit event projection includes id, source, port, observation/occurrence times,
revision, executionId and bounded JSON data, excluding private scope, causation,
resource/native references and subscription cursors. Clients match the returned
owner and execution to their request. `pudl huddle trigger-input` and MCP
`huddle_trigger_input` use the same read; older hosts reject/omit this feature.

This reads the exact recorded ledger without owner IPC, discovery, migrations or
trigger evaluation. Existing ledger-1 archives remain readable. Execution and
inbox records must agree in one bounded snapshot; event scope must match the
placement and a current or verified ancestor runtime. Missing/changing history
is an explicit error, never a reason to start/recover an owner. No runtime,
database or ledger format change is introduced.

Application **28.32** adds optional `include_agent: true` to live and retained
huddle history requests. Supporting replies can add `agent: {sessionId, projectId,
worktree, runtimeId?}` to operation records. The projection uses validated ask
targets, settled spawn/lifecycle receipts, or declared resume/restart targets.
Arbitrary node/readout results never become agent identities. No flag means no
new field, preserving strict older response consumers. CLI/MCP reject an explicit
flag before HTTP on older hosts; the IDE feature-detects it. Runtime/ledger/database
formats are unchanged, and private targets, account/native references and request
prompts remain outside this projection. Recorded identity does not prove current
runtime or native-conversation continuity.

The client-bundled authoring kit also carries a standalone executable fixture
runner under `testing/`. Existing asset reads return its source bytes; they never
execute it. Running copied assets is a separate local trusted-code command with
fake fetch/agent APIs, no host connection and no protocol/version change. Its
format-1 executable fixtures are distinct from Validate's contract sample files.

Application **28.31** adds local/SSH `POST
/api/huddle/:profile/definitions/:id/validate` with `{project_id, worktree,
fixtures?: string[]}`. At most 16 fixture paths are relative to the huddle root;
existing regular-file/symlink and 256 KiB file limits apply. The read-only request
uses normal source scope and capture; it needs no placement or capable runtime.
Inspection/discovery remain data-only and do not evaluate modules either.

The validation response retains `{valid, digest, diagnostics}` and adds
`checks: {modules: true, fixtures: [{path, digest, cases}]}`. The main digest names
captured graph/source; each successfully parsed fixture has its own byte digest.
Diagnostics are bounded to 512, preserving errors ahead of warnings. Stable codes
cover module syntax/type/import/contract and fixture structure/value failures.
No project module is imported or executed. This is declaration/contract validation,
not full TypeScript checking or provider/resource admission.

Format-1 contract fixtures contain up to 64 named cases per file: node id and one
or more of `inputs`, fully resolved `parameters`, completion `outputs`, and
`emissions: [{port, value}]`. Values reuse runtime port/parameter validation.
CLI/MCP `validate` uses the endpoint on 28.31+; optional CLI `--request` carries
`fixtures`, with the same MCP field. Older hosts retain graph-only validation and
reject explicit fixture requests before HTTP. Runtime, database and ledger
versions are unchanged; worker contract checks remain authoritative at execution.

Application **28.30** extends the existing component installation request with
`template: "builtin"` and a required `builtin: {component, version}` reference.
Other templates reject that field. The endpoint returns the existing installed
manifest/component shape; it publishes files without changing or activating a graph.
The IDE replaces the selected node's source in its ordinary undoable draft.

Local trigger contracts can declare `hostTrigger: {component, version}` with an
entry point and no separate `trigger` subscription. Private runtime capability
**`hostTriggerScripts: 1`** gates these components in addition to the selected
host source's existing capability. Preserve the pinned source's parameter schemas,
editors, required flags and capabilities. Added parameters belong to the adapter;
provider settings contain only declared host parameter names.

Raw root events retain the pinned host source identity and schema. Admission and
cursors use existing source machinery; routing queues a normal HuddleNode invocation
with `{event: data}` before forwarding its validated emissions. Agent operations
remain unavailable to trigger adapters. Result copies use existing HuddleReadout
delivery and `readouts: 1`. No database, ledger or ordinary runtime version changes.

Application **28.29** enables the existing `execution.queue` coalesce/drop values
and adds optional `execution.triggerAdmission: { [node]: {policy, maxQueuedEvents} }`
to format-1 definitions. Keys must resolve to triggers; limits remain 1–4096 with
the graph's total queue bound still enforced. Runtime **`admission: 1`** gates
non-queue defaults and presence of the new map before launch/Apply/owner activation.
Old definitions omit the map; supporting daemons still adopt old owners.

Private execution records gain optional admission disposition (`dropped`, or
`superseded` with replacement execution id). They retain terminal `cancelled` state
and a bounded explanatory error, so public history/Run shapes and state enums do
not change. Public projections deliberately omit the private disposition object.
Coalescence matches source, port, revision and activation, superseding pending
work only. Drop and supersession preserve event identities and atomic source cursor
progress; refusal rolls back the entire decision. No database migration or ordinary
agent/terminal runtime version changes are introduced.

Application **28.28** adds the version-1 `puddle.trigger.calendar-date` built-in
and gates its IDE catalogue entry. Private huddle **`calendar: 2`** supports it
alongside unchanged calendar-1 daily/weekday and one-off sources. Updated daemons
can adopt calendar-1 owners; older candidates cannot adopt calendar-2 owners.
The existing private schedule union adds `kind: "calendar-date"`, with months,
day, timezone, local time, missed policy, catch-up limit and retained `through`.
Event shape and source/activation/instant identity remain unchanged. Progress
commits atomically with event admission. Source settings use existing parameter
contracts; no REST shape, database migration or ordinary runtime version changes.

Node binding previews use existing shared parameter resolution in the frontend.
Sample variables are local and add no API fields or capability/version change.
Previewed resource selectors are not host-authorised bindings; Start/Apply and
exact active-revision inspection retain their existing contracts.

Missing-placement huddle recovery uses the existing native retained-buffer and tab
contracts. It adds no host request, schema, runtime capability or protocol version.

Unavailable-project huddle draft recovery and kind labels use existing session,
tab and retained-buffer contracts. Account migration/handoff explicitly accept
agent placements only. No schema or protocol version changes are introduced.

The frontend Start and run action requires existing revision-review support
(application 28.10). It composes Start → revision read → Run under one pending
user action, verifies the saved digest/variables and uses the exact returned
activation target. It adds no HTTP action, schema or protocol version. Lost replies
and connection changes are observation-only; neither mutation is retried.

Prompt previews are frontend-local and use the same formatter source as shipped
node templates. They add no request fields, runtime capability or protocol version;
sample values never become saved settings or execution input.

Application **28.27** adds optional `template: "manual" | "review-loop"` to the
existing inactive creation request. Omission retains blank creation. The UI and
CLI/MCP client refuse starters on older hosts; creation still requires a capable
selected runtime and uses ordinary authority/storage/placement gates.
Starters publish editable component sources, graph/layout, README and input fixture
under the new random-id directory; no runtime starts and no agent is selected.
The review starter requires explicit coder/reviewer session settings, declares the
chosen canonical worktree and uses five feedback rounds/ten turns. An approval
condition sends only successful reviews to Result. No runtime/ledger schema changes.

Application **28.26** adds local/SSH `POST
/api/huddle/:profile/definitions/:id/duplicate` with
`{project_id, worktree, name, expected_digest}` and the existing opened-huddle
response (201). It copies saved source into a fresh 32-hex id and stopped placement
in the same registered worktree. The selected runtime must support huddles; no
runtime is started. Source digest, profile authority, storage and selected release
are rechecked before publication/placement. The original graph/owner is unchanged.

Copying includes bounded ordinary UTF-8 project files, unreferenced components,
fixtures, README and layout, with two-pass consistency checks. It rejects links,
non-regular files, more than 128 files/256 entries, 256 KiB per file or 4 MiB total.
Only the manifest id/name change; literal bindings are preserved. Private execution
state, installation variables and secret grants are not copied. Publication uses
exclusive paths; partial files remain discoverable if a later step fails.
New-huddle UI, `pudl huddle duplicate` and `huddle_duplicate` gate on 28.26 and never
retry a lost reply. Existing creation/opening and runtime contracts are unchanged.

Application **28.25** adds `transform`, `format-text`, `condition`, `merge` and
`join` to the existing component-template installation request. The shared
catalogue gates these IDE choices on 28.25. Existing template names and response
shapes are unchanged. The templates are editable captured `HuddleNode` scripts;
they reuse existing completion ports, optional outputs and all/any activation.
No runtime capability, database migration or agent protocol changes are needed.
The bundled authoring kit publishes identical source and a complete flow example.

Application **28.24** adds optional owner `coalitionRecovery: 1`, requiring
`crashRecovery: 1`. The private containment union adds `darwin-resource-coalition`
with original identity, boot and a bounded uint64 resource-coalition id. Existing
HTTP/CLI/MCP crash-recovery requests and optional offers are reused unchanged.
Old owners without the capability continue existing work and retain their prior
recovery rules. A replacement carrying this containment requires the capability.

Before project execution, supporting launchd owners use their pinned read-only
native helper to capture kernel membership. Recovery refuses populated coalitions.
An empty coalition permits only normal service retirement, rechecked under its
existing owner/dispatch claims. Replacement requires a reaped coalition, rechecked
under source claims, seed copying and replacement startup. Missing native evidence
falls back only to explicit reboot recovery, never PID absence. Existing bounded
automatic recovery consumes the same proof. No agent-runtime protocol or database
migration changes. Serialized recovery snapshots normalize their private WAL-mode
header before deserialization; original files and committed WAL data are preserved.

Application **28.23** adds parameter editor `secret` and optional owner
`integrationSecrets: 1`. Source stores bounded logical references; Start/Apply
checks a private host grant scoped to profile, project, huddle and canonical
worktree. Existing owners without this capability continue existing graphs and
reject secret-bearing graphs. No database or agent-runtime protocol change occurs.

The private worker start/subscribe envelope adds optional `secrets`, separate from
the captured job, keyed by declared parameter name. It is bounded to 16 values /
64 KiB and supplied from current host configuration immediately before startup.
Script/trigger/readout contexts expose an optional frozen secrets map. No values
enter revision bindings, journals, process environment or public API responses.
Logs and worker failure/readout/health diagnostics are redacted for components
with secret declarations. Typed results remain the trusted adapter's responsibility.

Application **28.22** adds `write-report` to the existing component-template
installation request. The IDE gates this choice on 28.22; earlier template names
and response shapes are unchanged. The editable `puddle.readout.file` component
uses existing `readouts: 1` and `readoutObservation: 1` contracts, explicit worktree
binding, captured dependencies and durable delivery intent. It creates bounded
text/JSON reports without replacing existing paths and observes exact intended
contents. No new owner capability, database migration or agent protocol is needed.

Application **28.21** adds explicit local/SSH `POST
/api/huddle/:profile/sessions/:sid/readouts/observe-retained` with
`{owner: {runtimeId, incarnation}, operation_id}`. It uses the original captured
readout adapter and the existing observation worker/receipt path. It never starts
an owner, scheduler, trigger subscription or agent operation and never redelivers.
The optional `include_readout_observation: true` on retained-history requests
exposes eligible operation offers; reads themselves remain passive. Old requests
and responses retain their prior shapes. IDE and CLI/MCP gate the action on 28.21.

Admission requires exact retained placement/launch identity, an exited binding,
recorded clean shutdown with drained workers, launch consumption, and all runtime
retirement, revision and ledger writer claims. Disconnection or stale process data
is insufficient. Interrupted owners must first use the existing recovery path.
The daemon runs at most one 30-second observation worker, with bounded memory and
transport; it drains before maintenance and cancels/drains on shutdown. Claims and
memory remain held through positively observed worker exit. The original private
ledger records intent and known receipts; uncertain results remain unknown. Lost
HTTP replies require retained-history inspection, never automatic retry. Editable
source may be missing; the captured contract, envelope and execution must agree.
No database migration, owner capability or agent/runtime protocol change is needed.

Application **28.20** adds explicit same-execution native feedback behind optional
owner **`nativeFeedback: 1`**, requiring operations-2, completionEvents-1 and
completionPlans-1. Script manifests may declare `nativeCompletion`, the name of a
string parameter selecting a Turn completed node. `agent.askNative()` sends the
ordinary ask through the existing session/turn bridge, then waits for both its
retained result and the selected native source's matching automation event.
Standalone puddlang rejects native confirmation; ordinary asks are unchanged.

The private ask input retains its source generation, activation, cursor and exact
agent/conversation/segment. The existing operation intent transaction reserves a
bounded `native-completions` evidence row before dispatch. Native page admission
retains the terminal native turn identity and reply digest atomically with cursor
advancement. It never creates an automated root. Result and event may arrive in
either order; matching origin, turn number, conversation and reply produce one
worker response in the original invocation/execution. Existing turn/round/time
budgets, takeover handling, cancellation and owner-loss interruption apply.
Stopping/replacing a subscription rejects pending native waits without replay.
No new agent detector, agent protocol, HTTP route or database migration is added.
Old runtimes retain existing graphs; native-feedback source requires supporting
capabilities. Editable native prompt/review templates and their completion-trigger
selector are available on 28.20; generated authoring types include askNative.

Application **28.19** adds bounded automatic Linux huddle crash recovery behind
optional owner **`automaticRecovery: 1`**, requiring crashRecovery-1. The existing
private recovery provenance adds optional `automaticAttempts` (1–3), requiring
containment and a supporting replacement. Its value must advance the predecessor's
counter exactly; explicit/reboot recovery omits it and resets this automatic budget.
Older owners without the capability stay explicit-only. Public recovery request
and response shapes, database schema and agent runtime protocol are unchanged.

The daemon consumes existing authoritative huddle owner-loss reconciliation, then
uses the existing recovery launcher for armed same-boot interrupted owners only.
Stop/archive/placement/maintenance/storage checks apply before dispatch and under
source claims. Durable replacement intent prevents replay after a lost reply.
A serial, paginated coordinator shares placement checks with opted-in reboot
recovery and drains before launcher maintenance/shutdown. Reboot policy is separate.
Real Linux acceptance and macOS/detached descendant fencing remain pending.

Application **28.18** adds optional `after: "reboot" | "owner-crash"` to the
existing huddle recovery request; absent means reboot-only. CLI/MCP gate explicit
modes on 28.18. Opt-in `include_crash_recovery=true` alongside `include_recovery=true`
adds optional `recovery.crash_recovery: true` only when retained Linux containment
metadata matches the host. This offer is not proof of exit or replacement authority.

Optional owner **`crashRecovery: 1`**, requiring recovery-1, records a private
format-1 cgroup-v2 containment record before project execution. The existing private
recovery provenance may carry `containment` only for a same-boot recovery; a launch
with it requires crashRecovery-1. It binds full original identity, boot, kernel
cgroup path/device/inode and namespace. Source claims, seed copying and replacement
startup require unchanged proof of an empty/removed cgroup. Ordinary reboot recovery
keeps its existing provenance shape. Older owners/clients retain their previous
contracts. No application database, owner ledger or agent runtime protocol change.
Application 28.19 extends this with bounded automatic Linux recovery; other
platform descendant fencing remains unfinished.

Application **28.17** adds read-only local/SSH `POST
/api/huddle/:profile/sessions/:sid/triggers` with `{target}`. Optional owner
**`triggerInspection: 1`** accepts private `trigger-inspect` with exact generation
and activation and returns `trigger-report`. Public runtime inspection exposes
`trigger_inspection: true` only when requested with
`include_trigger_inspection=true` and supported by the owner. Older clients and
owners keep their existing shapes. CLI/MCP gate on 28.17.

Reports project installed source health, retained accepted-work counts and timer
progress without private cursors/event payloads, external polling, subscription
refresh or new persistent state. Per-source counts cover the inspected activation;
global backlog includes older activations. Inspection tolerates a failed owner or
missing project source but rejects a changed target. No database, ledger or agent
runtime protocol change.

Application **28.16** adds local/SSH `POST
/api/huddle/:profile/sessions/:sid/auto-start` with `{target, expected, enabled}`.
`expected` is the inspected setting. Opt-in `include_auto_start=true` adds
`owner.auto_start` only for owners advertising **`autoStart: 1`**, which requires
`recovery: 1`. Private `auto-start` checks the exact generation, activation and
previous value, then changes only the retained preference. It does not arm a
stopped graph, advance generation or reset schedules/cursors. Old clients and
owners keep their previous shapes and controls.

The daemon's paginated startup pass recovers only opted-in, armed owners from a
verified earlier boot. It excludes archived placements/projects and retained Stop
requests, rechecks source/placement/storage and verifies the opt-in again under
recovery claims. Existing replacement intent prevents another launch after a lost
reply. Same-boot daemon replacement adopts surviving owners normally. The setting
belongs to the current run: Apply and Interrupt/Resume preserve it; Stop suppresses
auto-start, and a fresh Start defaults off. Agent `autoResume` configuration remains
independent. No database or ledger migration is needed. CLI/MCP gate on 28.16.

Application **28.15** adds explicit local/SSH huddle reboot recovery, `POST
/api/huddle/:profile/sessions/:sid/recover` with `{owner: {runtimeId, incarnation}}`.
Runtime inspection includes optional `recovery: {owner}` only when requested with
`include_recovery=true`; older clients keep the previous response shape. The target
is recorded evidence, not proof recovery is available. CLI/MCP gate on 28.15.

Optional owner `recovery: 1` accepts private launch `recovery` provenance: source
identity, source/current boot UUIDs, bounded ancestor identities and a SHA256 seed
digest. A verified later boot and existing retirement/state/revision claims fence
the source; its permanent retired record is preserved. Migration **51** records one
successor and ends predecessor resources atomically with replacement preparation.
The new owner verifies the pristine copied ledger before opening it and interrupts
in-flight scripts before scheduler construction. Pending roots, captured revisions,
trigger cursors, budgets and receipts survive. Historical operations retain their
original callers and are observation-only through descendants. No agent runtime
protocol or ledger format bump is needed. Application 28.16 adds explicit auto-start
as described above. Application 28.18 adds explicit Linux same-boot recovery;
automatic Linux recovery follows in 28.19; native platform acceptance remains unfinished.

Application **28.14** adds `resume-agent`/`restart-agent` source templates and an
optional component `lifecycle: "resume" | "restart"` declaration. The declared
session binding captures conversation/account/provider/mode/worktree and the exact
outgoing runtime for restart. These graphs require optional owner `lifecycle: 1`,
which depends on operations-2 and spawns-1. Older graphs/agent owners are unchanged.
Private `lifecycle-page`, `lifecycle-claim`, `lifecycle-settle` and
`lifecycle-unavailable` messages share the existing bounded authenticated owner
transport and daemon dispatch queue. Worker `resume`/`restart` operations carry a
declared reference; standalone puddlang runners reject these operations for now.

Migration **50** retains host lifecycle intent, restart impact review, replacement
runtime and readiness outcome. Existing runtime preparation atomically binds the
new owner before launch; only a fresh owner claim may call the ordinary session
resume/restart service. Retained outcomes bind the original scope, request and
agent handle by receipt. An unlaunched lifecycle attempt suppresses boot auto-resume
for its original placement until a separate explicit launch changes ownership.
Uncertain calls are observation-only; they never restart
or resume again. Lifecycle results permit same-execution handle use without
spawn-cleanup ownership. The existing private ledger/caller-origin formats and
agent runtime protocol remain unchanged.

Huddle ask/spawn intent now has an additive owner-private `operation-origins`
collection in the existing ledger-1 generic records table. Format-1 rows retain
caller `RuntimeIdentity` plus invocation id under the operation key and execution
parent. They commit atomically with intent and share existing byte/count bounds.
No public/owner message, capability, schema version or `operations` row shape
changes; older readers ignore the separate collection. Legacy rows are not
backfilled during ordinary operation and continue to use their original immutable
launch identity. Explicit 28.15 recovery derives missing legacy origins only from
the verified source launch. Provenance alone never authorises replacement.

Application **28.13** adds local/SSH read-only `POST
/api/huddle/:profile/sessions/:sid/revision/retained`. Input is
`{owner, revision?, expected_digest?, entry?}`. `owner` names the exact recorded
runtime/incarnation. Without `revision`, inspect the last recorded activation;
with an explicit digest, inspect that immutable retained source bundle. Historical
source does not imply particular activation settings: the response's `activation`
is null when a digest was supplied. Optional `entry` selects exact file/contract
text; optional `expected_digest` compares with that exact saved source capture.

The response is `{source: "retained-revision", observed_at, owner, revision,
activation, saved, entries, content?}`. Activation uses the existing deliberate
public projection. Entries/content reuse the bounded revision-review shape;
recorded data is not a live control target or Apply authority. No owner contact,
execution, replay, directory creation or migration occurs. Identity/launch checks
and immutable bundle digest validation precede inspection; last-activation reads
also verify ledger identity through the 28.12 snapshot reader. History/review share
the existing one-workspace/eight-request limit. Saved comparison retains repository
locking and authority/placement rechecks. Missing project source still permits
retained-only reads. A supporting daemon remains necessary.

CLI `retained-revision` and read-only MCP `huddle_retained_revision` gate on 28.13
and verify owner/revision/saved digest/entry correspondence. History offers Recorded
activation and Execution source, sharing the read-only source viewer. Selected
source requests pin the returned revision instead of following a later activation.
Recorded views do not offer Apply or retry a failed read automatically. Existing
live revision/diff APIs and all runtime, ledger and database versions are unchanged.

Application **28.12** adds local/SSH read-only POST
`/api/huddle/:profile/sessions/:sid/history/owners` and `/history/retained`.
The owner catalogue takes `{after?: {created_at, runtime_id}}` and returns
`{source: "recorded-bindings", records, next}` with at most 64 newest-first
recorded runtime identities/builds/states/timestamps. The cursor orders timestamp
and runtime id together; these states are not live owner evidence.

Retained pages take the existing exact `owner`, `collection`, `after` and required
execution `parent`, without `include_readout_observation`. They return
`{source: "retained-ledger", observed_at, history}`; history uses the existing
bounded public record projection and cursor. Reads work with a stopped or
unconnected owner and missing project source, while the supporting daemon is
available. They never connect/start/reconcile an owner, invoke a readout or change
an execution outcome. Existing live `/history` semantics are unchanged.

The controller rechecks profile/placement authority and binds private launch and
ledger identity to the exact recorded runtime/incarnation. History and revision
reads share one workspace with at most eight queued/active requests. Snapshot
readers never open the original with SQLite: stable main/WAL copies use private
scratch, and a checkpointed main file uses an immutable in-memory copy. Bounds are
128 MiB main, 256 MiB WAL and the existing 256-row/1 MiB history page; actual SQL
body sizes are checked before materialisation. Missing/changed/unsupported state
fails without creation, migrations, retry or owner recovery. Scratch is removed
on normal success/failure; crash-orphaned OS temporary files remain a resource
acceptance consideration. No owner protocol, ledger or application database
migration is added.

CLI `pudl huddle history-owners|retained-history SESSION_ID --request JSON` and MCP
`huddle_history_owners`/`huddle_retained_history` require 28.12. They are read-only
and verify exact owner/collection/page correspondence. The IDE's History action
opens recorded runtimes when no connected owner is available; live history offers
Recorded runtimes navigation. Recorded views label provenance/read time, do not
poll copied ledgers or clear uncertain-command review, and expose no readout
reconciliation controls. Older hosts retain connected-owner history.

Application **28.11** adds local/SSH `GET/PUT
/api/huddle/:profile/definitions/:id/source`. GET takes the existing explicit
project/worktree query and returns `{document, files}` from one verified capture;
files map relative source paths to exact UTF-8 text, including referenced scripts.
PUT takes `{project_id, worktree, expected_digest, edit: {file, content}}`, with
file restricted to `huddle.json` or `layout.json`. Strict current JSON validation
does not reserialize content: whitespace, CRLF, key order, Unicode and omitted
defaults remain as submitted. Unknown/future document fields and lossy Unicode
are rejected. JSON documents must have no BOM; script BOMs remain captured bytes.

Source limits remain 128 files, 256 KiB per file and 4 MiB per closure. The source
PUT body permits JSON escaping overhead (six times the per-file limit plus 16 KiB),
while decoded text retains the ordinary byte bound. Both old structured saves and
new text saves share the repository lock, registered worktree/profile authority,
whole-capture digest comparison, storage admission and final synchronous source
rechecks before publication. Each save changes one file. The reply is a fresh
observed capture after publication; failed observation/lost replies never imply
that nothing was saved, and may not be retried automatically. Reads and saves
need no owner or supporting installed runtime and never evaluate/activate code.

CLI `pudl huddle source|save-source HUDDLE_ID --project ID --worktree ABSOLUTE`
and MCP `huddle_source`/`huddle_save_source` require 28.11. Save-source additionally
takes `--request JSON` with exactly `expected_digest` and `edit`; MCP includes the
explicit location/id in its strict arguments. Clients verify source/document
identity and SHA-256 using the unchanged canonical revision encoding, and a save
reply must contain exactly the submitted file text. Stale, mismatched or uncertain
replies trigger no lookup/retry/fresh digest substitution. Old document routes and
response shapes remain unchanged. No runtime, remote, database, owner or ledger
version changes. The IDE now selects this transport for manifest/layout buffers
on supporting local/SSH hosts. Optional private `DesktopBufferSnapshot.baseRevision`
contains format-1 scoped identity, digest and per-file/contract hashes; malformed
or unknown metadata is discarded without discarding text. Missing metadata
requires explicit source review before a guarded save. The native format remains
4; older shells may omit the field and thereby require review after restoration.
No metadata is source or execution authority. Ordinary older-host file saves
remain available, but captured drafts cannot silently downgrade to them.

Client-local `pudl huddle authoring [asset-path]` and stdio MCP `huddle_authoring`
now list/read the bundled authoring kit. MCP takes strict `{path?: string}`;
an exact inventory name selects a schema, declaration, template or fixture.
Replies label `format: 1`, `application` (the bundled client protocol), and
`source: "bundled-client"`, plus `files: [{path, bytes}]` or `{path, content}`.
The CLI performs no connection setup; MCP reads require no host capability and
perform no host calls. Source validation/activation remain separate. No HTTP/WS,
application/runtime/remote protocol, database or owner-ledger format changes.

Application **28.10** adds local/SSH read-only
`POST /api/huddle/:profile/sessions/:sid/revision` and `/diff`.
Both take an exact `target`; diff additionally requires `expected_digest` from
saved-source inspection. Optional `entry: {kind: 'file' | 'component', path}`
selects one retained source file or resolved node contract. The response projects
`target`, `active: {id, revision, worktree, variables, bindings, appliedAt}`,
`saved: {digest, diagnostics} | null`, and a bounded `entries` inventory with
before/after SHA-256/byte counts and retained/unchanged/added/removed/modified status.
Optional `content` contains the selected entry's before/after text (null for an
absent side). Source bytes stay exact; resolved contracts use canonical JSON.
No modules execute, revisions publish, source saves or activation occur.

The controller verifies a bounded read-only snapshot of existing ledger-1 identity,
control and activation records, then reads the verified retained revision. It
creates no ledger/revision directories and performs no migrations. One review
workspace runs at a time, with at most eight pending reviews. Saved capture uses
the existing registered worktree/repository lock; authority and the full owner
control target are rechecked after asynchronous work. Source deletion does not
block retained-only inspection. Stopped/disconnected owners remain unavailable.
Inventory size is bounded by both source closures; selected text cannot exceed
the existing 32 MiB retained record bound (ordinary source files remain 256 KiB).

CLI `pudl huddle revision|diff SESSION_ID --request JSON` and MCP
`huddle_revision|huddle_diff` (`{session_id, request}`) gate at 28.10 and advertise
read-only behaviour. Clients reject substituted targets/digests/selected entries.
The IDE gates Active revision and Apply comparison at the same floor, preserving
older hosts' existing Apply flow. Existing runtime inspection shapes and all
ordinary runtime (1.2), remote (5), database (49), owner and ledger versions remain
unchanged; no new owner capability is required.

CLI/MCP placement tools now expose `huddle_session`, `huddle_archive` and
`huddle_unarchive` with strict `{session_id}` arguments under
`api/huddle/tools/placement.ts`. The CLI spelling is `pudl huddle
session|archive|unarchive SESSION_ID`. They require the existing 28.2 feature floor.
The client first verifies the huddle kind and selected profile through the scoped
runtime inspection route, then uses existing ordinary session GET/archive/unarchive
routes under the same local/SSH authority. Archive targets the placement's current
owner through normal session lifecycle; it does not promise exact-incarnation
semantics. Unarchive returns stopped. Mutations are never retried automatically.
This additive stdio catalogue changes no HTTP/WS, application/runtime/remote,
database or owner-ledger version.

CLI/MCP now also expose inactive huddle create/open and the existing runtime,
Start/Apply/Run/Interrupt/Resume/Stop/history/readout-observation controls. Shared
tool contracts live under `api/huddle/tools/{source,execution,placement}.ts`; MCP execution
arguments contain explicit `session_id` and `request`, matching the current HTTP
body. Runtime inspection takes only the session id. Source/placement tools use
the 27.1 feature floor; core execution requires 28.2, readout observation requires
28.6, and custom-trigger inspection opts in only on 28.7+. Resume maps to `rearm`.
Tool metadata describes JSON values while actual dispatch retains the existing
bounded JSON custom validator. No HTTP/WS schemas, application/runtime/remote
versions, database or ledger formats change. Tools never infer a newer target,
generate a replacement event id or retry an uncertain mutation.

The CLI now exposes huddle source discovery/inspection/validation through
`pudl huddle list|inspect|validate` and additive stdio MCP tools
`huddle_list`, `huddle_inspect`, `huddle_validate`. Their shared strict arguments
live in `api/huddle/tools/`: explicit project id, absolute host worktree and
huddle id for inspect/validate. Validation projects the existing document's
digest/diagnostics to `{valid, digest, diagnostics}`; it is not runtime admission.
The selected local/SSH authority/profile and existing inactive GET routes are
reused. Capability gating requires a compatible current-major daemon and the
existing 27.1 feature floor. No application HTTP/WS, runtime, remote, database or
ledger version changes are introduced; the stdio tool catalogue is additive.

Application **28.9** adds `prompt-spawned-agent` and `review-spawned-agent` to the
existing local component-template request. Optional input `scope: "execution"`
declares one immutable retained delivery per execution/node/port. Omitted scope
and explicit `activation` preserve ordinary join matching. Outputs cannot declare
scope. Execution inputs must be required on an `all` component that also has a
normal required input, and cannot be feedback destinations.

Optional runtime/daemon `executionInputs: 1` gates launch, Apply, owner admission
and adoption. Default metadata advertises it; older owners keep their existing
graphs but reject the new contract before activation. Private `execution-inputs`
ledger rows retain the exact delivery/value; pinning and readiness fan-out are
atomic with emission acknowledgement. No IPC command or public response addition
is needed. Template UI requires 28.9; existing template gates remain unchanged.
Database 49, ordinary runtime 1.2, remote 5 and huddle owner/ledger versions remain
unchanged. The private ledger's existing generic collection storage needs no schema
migration; the capability prevents an older controller adopting the new owner.

Application **28.8** adds `spawn-agent` to local/SSH component-template requests.
The UI gates this option on 28.8 while retaining Prompt/Review on 28.3. Response
shapes are unchanged. Runtime/daemon metadata now advertises optional `spawns: 1`
with `operations: 2`; older owners remain supported without spawn operations.
Private cleanup state additionally admits `released`, derived only from an
execution’s captured `retain-owned` policy. It is not host exit evidence and
cannot be supplied as a cleanup settlement outcome. Database 49, ordinary runtime
1.2, remote 5 and huddle owner/ledger versions are unchanged.

Private owner IPC now carries the bounded spawn outbox contracts through separate
`spawn-page`, `spawn-claim`, `spawn-settle` and `spawn-unavailable` commands and
`spawn-page`, `spawn-claim`, `spawn-settled` replies. Spawn pages also carry separate
retained/pending/confirmed/released cleanup state. `spawn-cleanup-settle` accepts exact
unadmitted/unlaunched/stopped evidence and replies `spawn-cleaned`;
`spawn-cleanup-unavailable` retains a bounded failure without clearing intent.
These extend the spawn contract. Existing ask schemas are unchanged.
Both client and owner require optional `spawns: 1`, which requires `operations: 2`.
This contract is now advertised in default runtime/daemon metadata. Lifecycle cleanup is now connected through
the retained owner ledger and exact host stop service. Start/Apply resolve explicit
account/provider/project resources and canonical registered worktrees, rechecking
admission after asynchronous work. Graphs declaring these resource editors require
the spawn capability at host and independent owner admission; ordinary scripts and
existing ask bindings keep their original requirements. The daemon
now composes automatic host dispatch under this gate. Unsupported owners are rejected locally before writing a spawn
command; the owner independently checks its launch capability. Existing strict
older-owner state/launch shapes remain unchanged when the optional capability is
absent. The original private transport added no public HTTP/WS message. Application 28.8
adds the template request above; ordinary runtime 1.2, remote 5,
database 49 and huddle owner/ledger versions remain unchanged.

Database **49** adds retained huddle spawn readiness outcomes (bounded to 32 KiB)
and consumed cleanup attempts. The internal `huddleSpawnOutcomeSchema` binds an
exact agent target and receipt. These records support host observation after lost
replies. They now also participate in the gated private owner protocol above;
there was no public HTTP addition in that slice. Spawn rollout is described above.

Database **48** adds private host huddle spawn mappings. Internal
`runtime/huddle/operations/spawns.ts` defines exact owner/execution/invocation
scope and resolved creation settings for the host admission foundation. These
schemas now also participate in the gated private owner protocol above. The
original admission slice changed no wire shapes. The automatic dispatcher is now
composed alongside resource admission, lifecycle cleanup and the 28.8 template rollout.
Selected-daemon database compatibility uses the existing migration-version gate.

Application **28.7** adds optional local trigger manifest policy
`trigger: { resume: 'continue' | 'fresh' }`, required for local trigger entries.
Optional huddle role capability `customTriggers: 1` gates launch/Apply/adoption.
`GET /api/huddle/:profile/sessions/:sid/runtime?include_custom_triggers=true`
opts into `owner.custom_triggers` on supporting connected owners: at most eight
node/health entries, with messages but no private cursor. Omit the field unless
requested, preserving older strict clients and ordinary mutation response shapes.
The UI requires application 28.7 before requesting it.

Private worker transport adds `subscribe` jobs (captured closure, subscription id,
parameters/bindings and cursor), `opened` readiness, and acknowledged `trigger-emit`,
`trigger-checkpoint` and `trigger-health` calls. Subscription requests carry a
monotonic safe-integer sequence; bounded pending/rate windows replace the ordinary
script lifetime request-id set. Startup remains bounded; readiness clears that
deadline. Ordinary script/readout request bounds remain unchanged. Eight private
ledger source slots retain cursor, health and exact activation/generation. Emission
commits source progress with event/root admission, preserving deduplication after
lost acknowledgement. Interrupt/Stop/Apply fence callbacks and wait for worker exit.
A source failure is isolated; unknown termination/persistence prevents clean owner
retirement. Optional owner-state `customTriggers` contains only public health.
Application API additions are opt-in; ordinary runtime protocol 1.2, remote protocol
5, database 47 and huddle owner/ledger versions are unchanged. Old huddle owners
remain supported but cannot execute graphs requiring custom subscriptions.

Application **28.6** adds local/SSH
`POST /api/huddle/:profile/sessions/:sid/readouts/observe`, binding a reviewed owner,
activation/generation and operation id. The response acknowledges acceptance only.
Optional `readout_observation: true` on connected runtime inspection and eligible
unknown operation history enables the history action. An older runtime remains
inspectable and executable without this action. Emit these additions only when
the caller opts in with `include_readout_observation=true` on the runtime query or
`include_readout_observation: true` in the history request; older strict response
readers retain their previous shapes. Optional private capability
`readoutObservation: 1` requires `readouts: 1` and gates `readout-observe`; ordinary
agent/terminal IPC, remote protocol 5, database 47 and huddle owner/ledger versions
are unchanged.

Observation uses the operation's retained revision, activation, envelope and
declared `observe` method. It shares worker concurrency/memory admission, has a
30-second deadline, and participates in Interrupt/Stop and positive-exit fencing.
Only consumed unknown readouts in ended executions are eligible. No agent operation,
event emission, delivery resend or graph continuation is permitted through this
path. A known receipt survives lost acknowledgements. Lost command replies are
observation-only; neither reconnect nor history refresh schedules another worker.
Subsequent inconclusive observations require another explicit command. No offline
owner reconciliation or automatic owner-crash recovery is introduced.

Application **28.5** adds optional `readout` delivery declarations to local huddle
component manifests: idempotency support, `none|observe` reconciliation and
`none|signal` cancellation. Local readout entries must declare these fields;
existing script and built-in contracts are unchanged. Optional private huddle
capability `readouts: 1` gates launch/Apply and daemon adoption. Existing agent/terminal
IPC, remote protocol 5, database 47 and huddle owner/ledger versions are unchanged.

The previously unused delivery SDK envelope now contains the complete named
`inputs` map instead of a single `port/data` pair, preserving joined input ports.
It retains the root event, source port, scope, revision, invocation and idempotency
key. Delivery results may include completion `outputs` only with `delivered`.
This draft SDK change does not replace a previously sent application message.
Private worker jobs optionally carry the exact delivery and `deliver|observe` mode;
`readout-result` requests record outcomes before acknowledging the worker. A single
consumed `readout` operation precedes source evaluation. Unknown/failed outcomes
cannot publish completion outputs. Confirmed delivery and worker exit remain
separate evidence; no automatic delivery retry or completed-script replay exists.
Explicit owner/API reconciliation is available through application 28.6 above.

Private agent/terminal runtime protocol **1.2** adds a separate `native-turns`
read request/response, optional `state.native_turns` source status and optional
`agent.native_turn_events: 1` availability. Inspect both protocol and provider
availability before subscribing; an older owner or an unsupported adapter is not
upgraded or replaced automatically. The ordinary event union, acknowledgement
stream and launch seed are unchanged. Older controllers ignore the added fields
and never receive unsolicited new event kinds. Application 28.4, remote protocol 5,
database 47 and huddle owner/ledger contracts are unchanged.

Native observations use `runtime/native-turns.ts`: exact conversation and correlated
turn identity, segment id, currently bound placement (nullable before adoption),
owner observation timestamp, event/outcome and attribution. `start-turn.origin` is
optional huddle/execution/operation causation supplied by the trusted host caller
only for supporting runtime protocols. The accepted ask passes immutable context
into its adapter; completion/cancellation cannot borrow a later ask's identity.
External observations carry no automated context. Missing automation context is
explicitly unknown.

The owner retains at most 128 observations and 2 MiB in its private
`native-turns.json`, independently of ordinary event acknowledgement. Each source
has an epoch, monotonic head and conservative loss floor; pages contain at most
16 observations and 2 MiB. Null establishes a baseline. Epoch/retention/ahead gaps
are explicit, as is pending persistence. Memory/disk failures do not terminate an
unrelated agent PTY. Clients must not admit pending or gap pages as complete history.
The hook-based interactive control reports started/completed/failed/interrupted
observations, matching exact native turn ids and prompt hashes for automated asks.
Unmatched completion proves a gap unless a terminal observation is still retained.
Late acknowledgement of an already-ended ask retains its origin and reports
interruption. Exhausted retired attribution reports a gap and unknown origin;
it cannot reclassify a delayed automated prompt as external input.
Headless adapters use `command:<uuid>` turn keys from the exact private command
invocation; these are correlation keys, not claimed provider-issued turn ids.
Native identity must bind before publishing observations, and successful completion
requires both the bounded native result and exit 0. All headless invocations are
automated; missing caller context remains unknown. Cancellation, binding loss and
source memory refusal cannot become successful external-input events. This uses
the existing optional availability field without another protocol version change.
Interactive Codex owners now observe exact native turn ids on their existing
structured connection. Correlation waits for the matching injected RPC response;
cancelled/unanswered asks cannot become external input. Source buffers are bounded
separately from essential asks, with gaps and unknown attribution on loss. Trusted
in-process identity delivery preserves event/segment ordering inside native batches;
legacy loopback delivery remains available but does not advertise this observation path.
Automatic huddle completion-node delivery is implemented below; native-provider
acceptance remains pending.

Internal huddle completion subscription schemas now live in
`runtime/huddle/triggers/completions.ts`. Eight sources pin exact runtime identity,
selected session, native segment/conversation, activation/generation and cursor.
The owner ledger core admits only contiguous durable pages and external successful
completions, atomically with cursor advancement. Automated/unknown outcomes do not
start new executions. Optional `completionEvents: 1` now gates private
`completion-sources`, `completion-events` and `completion-unavailable` messages,
plus optional `completionBaselines` on Arm/Apply. Old owners remain supported and
must not receive these messages/fields. Baselines are checked before intent changes;
deliveries bind the complete retained source, including cursor. Stale replies cannot
fail a newer subscription. Private source replies are bounded to eight entries,
pages retain native limits, and gaps/pending persistence are never admitted.
Optional `completionPlans: 1` separately gates private read-only `completion-plan`.
The request can include a proposed Apply activation; otherwise it reads the current
retained activation, including while interrupted. Its bounded response identifies
generation/activation/revision and at most eight explicit node/session/worktree
selections. Host controls capture durable native baselines only after queued review,
rechecking target and caller authority after reads and immediately before dispatch.
Older completion-event owners receive no new plan request. The component is now
in the public creation catalogue. Host launch/Apply requires both capabilities;
existing event-only owners keep their supported private protocol. Automatic
delivery reads retained owner cursors and retries transient observation failures
without rebasing. The editor exposes explicit worktree/live-agent settings. Existing
application/runtime/remote and huddle owner/ledger versions remain unchanged.

Database **47** retains bounded host session observations. Optional private huddle
capability **`sessionEvents: 1`** enables `puddle.trigger.session@1`. Existing owners
without it remain supported; older candidates cannot adopt owners requiring it.
Shared cursor/page/record schemas live in `runtime/huddle/triggers/session-feed.ts`,
source/settings schemas in `triggers/sessions.ts`. Application 28.4, ordinary runtime
1.1 and huddle ledger format 1 remain unchanged; no new public route is added.
Existing host compatibility inspection also requires database-47 support.

The stream retains a random epoch, monotonic head and conservative loss floor.
Placement/status/audit observations commit with their source writes, retain exact
observed scope and omit arbitrary audit payloads. Explicit baseline reads do not
replay history; epoch mismatch, expired retention and ahead cursors report gaps.
Rows are bounded to 8 KiB and 4,096 sequence positions; pages to 64 rows and 128 KiB.
Readers must supply previously authorised profile/project/worktree scope. Status
observations are not exact native turn completions. The separate native source above
supplies the Turn completed trigger.

Private `session-sources`, `session-events` and `session-unavailable` messages are
gated on the capability. Up to eight `session-sources` ledger slots retain exact
node/revision/activation/generation, scope, status filters and cursor. Every page
and all its admitted executions commit together. Page requests bind the entire
retained source, including its cursor; stale deliveries reject without failing a
new activation. Genuine feed gaps fail the owner rather than silently resetting.
Arm and Apply accept an optional private `feedBaseline`, captured by host controls
after queued review. Session graphs require it before arming; older owners receive
no added field. Resume and armed Apply start fresh, while controller reconnect
continues retained progress. Delivery checks owner/profile/project/worktree scope,
excludes huddle observations and drains with host maintenance. A lost acknowledgement
requires re-reading owner cursors before subsequent delivery.

Optional private huddle capability **`git: 1`** enables `puddle.trigger.git@1`.
Launch/Apply and independent-owner validation require it; old owners remain
supported, while old candidates cannot adopt owners requiring it. Application
28.4, ordinary runtime 1.1, ledger format 1 and database schema 46 are unchanged.
The node uses existing explicit worktree bindings and event/parameter contracts.

Eight reusable private `git-sources` slots retain exact node/activation/generation,
canonical repository/common-directory identity, baseline/pending observations and
batch progress. Up to 64 ref changes carry old/new OIDs and symbolic targets,
with a worktree resource and no invented occurrence timestamp. Event/cursor/batch
progress commit together, advancing the baseline only after the final batch.
Start/Resume/armed Apply establish fresh baselines. Common-directory reads/watches
are shared across linked worktrees; worktree HEAD remains distinct. Cancellation
retains subprocess ownership through close and scan capacity through settlement.
This does not add a public command, remote authority or automatic crash recovery.

Optional private huddle capability **`filetree: 1`** enables
`puddle.trigger.filetree@1`. Older owners remain supported; selected runtime
launch/Apply and independent-owner validation require the capability before
observing files. Older daemon candidates cannot adopt owners requiring it.
Application 28.4, ordinary runtime 1.1, ledger format 1 and database schema 46
remain unchanged. The component uses existing worktree parameters and event shapes.

The owner ledger keeps at most eight reusable `filetrees` slots, each with exact
node/activation/generation, canonical worktree, bounded baseline/pending snapshots
and admission progress. Events carry a worktree resource and up to 64 regular-file
net changes; no exact filesystem occurrence time is invented. Batch cursor progress
commits with admission and the baseline advances after the last batch. Refusal
retains pending changes. Initial arming, Resume and armed Apply establish a fresh
baseline rather than replay paused activity. Cancellation fences async scans before
ledger access; clean owner shutdown requires their settlement. These records do
not add automatic owner-crash/reboot recovery or a public health/history command.

Optional private huddle capability **`calendar: 1`** enables the version-1
`puddle.trigger.calendar` and `puddle.trigger.date` built-ins. Older owners without
this capability remain supported; older candidates cannot adopt owners requiring
it. Launch/Apply and independent owner validation check the exact capability.
Application 28.4, ordinary runtime 1.1, ledger format 1 and database schema 46 are
unchanged. Components use existing parameter/event shapes; no public message changes.

The bounded `schedules/current` ledger record holds calendar progress and one-off
pending/admitted/skipped disposition. Admission, source cursor and schedule progress
commit together. Event identity includes source, activation and scheduled instant;
it excludes control generation so Resume cannot replay a consumed occurrence.
Calendar Resume excludes paused time without moving progress backwards. One-offs
retain consumption within an activation. New Apply/Start intent creates a fresh
activation and can fire a past one-off again. Calendar conversion uses an explicit
IANA timezone, skips missing civil times and selects the earlier repeated time;
coalesce/skip/catch-up count actual instants. Observation gaps over 366 days block
until explicit lifecycle recovery. These records do not enable automatic reboot
or owner-crash recovery.

Optional private huddle capability **`timers: 1`** enables the version-1
`puddle.trigger.interval` built-in. Launch/Apply and owner validation require this
capability before arming interval graphs. Existing owners without timers remain
supported; daemon adoption metadata must cover every retained owner capability.
Ordinary agent/terminal runtime 1.1 and application 28.4 are unchanged: this adds
no REST/WS field or command. The built-in uses existing component/parameter shapes.

The owner ledger retains one bounded `intervals/current` record under ledger
format 1. Schedule generation, anchor and occurrence progress are written with
normal durable admission; advancing a timer and admitting its event are atomic.
Arming after interruption and applying a revision start new schedule anchors.
Trigger missed-occurrence policies are distinct from the graph queue policy,
which currently still requires `queue`. Owner/controller loss is not permission
to replay an admitted occurrence or resume an arbitrary script body.

Application **28.4** reserves `expected_mtime_ms: -1` on the existing worktree-file
PUT for exclusive creation of an absent file. The host uses `wx`; an existing file
or symlink returns `409 stale_file` without replacement. Other conditional and
unconditional saves retain their existing semantics. Frontends must check 28.4
before requesting absent-file creation; older hosts reject a missing-file
conditional write. No message shape, runtime contract or database change is made.

The IDE now treats an absent `.puddle/huddle/<id>/layout.json` as a clean virtual
layout only after reading a valid sibling definition. Its draft baseline is -1;
opening does not publish files. Huddle tabs hold both manifest and layout buffers
for dirty review, recovery and transfer. Layout/source saves remain independent
file writes, not a multi-file transaction. Graph movement uses shared editor drafts
and separate layout undo, with pointer cancellation and layout-version checks.

Application **28.3** adds local/SSH
`POST /api/huddle/:profile/definitions/:id/components`. Its strict body contains
`project_id`, `worktree`, `template` (`prompt-agent` or `review-agent`) and a
`component` directory key. It returns `{ manifest, component }` after materialising
ordinary `node.json`, `run.ts` and `prompt.ts` files in that huddle's
`nodes/<component>/`. The request uses existing project/worktree authority and
storage admission; remote profile leases remain denied. Identical existing files
may be retained and missing files filled; different existing source is never
overwritten. Publication is separate from graph editing and activation. A lost
reply requires source inspection; clients never automatically retry. Partial
publication can leave unreferenced source files. The editor resolves saved local
contracts through existing worktree file reads. Agent templates use the existing
`operations: 2` execution capability; no runtime contract, database migration or
remote protocol change accompanies this application addition.

Application **28.2** adds local/SSH huddle execution under
`/api/huddle/:profile/sessions/:sid`: GET `runtime`; POST `start`, `apply`, `rearm`,
`run`, `interrupt`, `stop` and `history`. The placement supplies its immutable
project/worktree/definition scope. Start accepts an inspected `expected_digest`
and explicit `variables`, captures saved source, launches one capable owner and
arms it without sending input. Apply additionally requires the inspected owner,
incarnation, generation and activation id. Rearm, Run, Interrupt and Stop require
that same target; Run also carries a caller-generated UUID `event_id`, node id
and explicit JSON data. Reconnection never authorises automatic mutation retries.
Start after uncertain launch/arming must first inspect the retained owner.

History is a bounded read submitted with POST: select one runtime/incarnation,
collection and ordinal cursor, with an execution id required for invocation and
operation records. Refresh earlier pages for mutable outcomes. Explicit public
projections omit private owner identity/launch data and operation inputs/targets.
Disconnected owners have no actionable target or invented lifecycle state.
Schemas live in `api/huddle/execution.ts`; clients feature-detect 28.2. The IDE
execution UI now uses these APIs; stopped-owner history and active-revision detail
remain pending.
Manual input, local scripts and result readouts are executable. Supporting owners
now also accept declared session bindings for attach/ask scripts; unsupported
selectors and external adapters are rejected before launch. Existing owners
remain usable if the selected default loses huddle support. Remote profile leases
and the connector still deny all huddle routes. Ordinary runtime 1.1, private
huddle contracts, database schema and remote protocol 5 are unchanged.

Private database migration **45** adds host-side huddle caller/agent-turn mappings
and exact owner-result receipts. The internal dispatcher shares ordinary agent
runtime 1.1 without new agent IPC or public routes. Release capability metadata
advertises the new database requirement through the existing schema boundary.

The optional private huddle **`operations: 1`** capability introduced
`operation-page`, `operation-claim` and `operation-settle` in owner contract 1.
Pages bound agent-operation scope, request, state and outcome to 16 records/1 MiB.
Claims consume intent before external dispatch and never grant a second send.
Settlement stores the exact terminal result/receipt before confirmation; lost
replies require observation. Legacy owners without this capability retain their
original metadata and refuse these commands; adoption metadata must cover every
required capability. Shared contracts live in `runtime/huddle/operations/`.
Puddlang attach references now accept 4,096 characters for resolved huddle agent
bindings; references alone grant no authority. Application, ordinary runtime,
and ledger versions are unchanged.

Private huddle **`operations: 2`** adds `operation-unavailable` with exact scope,
a bounded error and an explicit positively-unsent flag. An unsent operation stores
`{ rejected: string }` as a failed outcome; uncertain sends retain unknown state
and fail the waiting node. Automatic host dispatch and agent-capable Start/Apply
require capability 2. New daemons adopt capability 1 and legacy owners too; older
candidates cannot adopt capability-2 owners. Migration **46** retains one exact
cancellation attempt per huddle agent turn. Production dispatch shares ordinary
puddlang busy admission, drains through host maintenance and preserves admitted
turns on daemon shutdown. No new public route or ordinary agent IPC is added.

Application **28.1** adds local/SSH `PUT /api/huddle/:profile/definitions/:id`.
The body contains an explicit project/worktree, `expected_digest` from inspection,
and one `edit`: `{ file: 'huddle.json' | 'layout.json', value: <matching document> }`.
The directory id comes from the route and cannot change. A stale captured source
returns `409 huddle_source_changed`; successful saves return the observed document
and diagnostics. Each request publishes one file, never an activation. Inspect
after an uncertain reply; do not retry using a substituted digest. Clients must
feature-detect 28.1. Existing read/create/open shapes, runtime contracts, desktop
format and remote access remain unchanged.

Application **28.0** adds `huddle` to the closed workspace tab union. Frontend and
daemon must upgrade together; existing session kinds and ordinary runtime 1.1
remain unchanged. Huddle tabs bind a placement UUID, have their own layout/native
identity and never attach a PTY. Sidebar creation uses the existing 27.1 inactive
authoring API. Desktop recovery format **4** migrates versions 2 and 3; old readers
reject it. The optional private `windows.huddles` capability gates opening and
working-set writes, including seeds with parked huddle tabs. Named layout envelopes
remain unchanged, with their tab content governed by application 28. No runtime
execution or remote-operation contract changes in this increment.

Application **27.1** adds local/SSH inactive huddle authoring under
`/api/huddle/:profile`: GET availability, GET definitions and individual captured
documents, POST definitions and POST open. Creation requires an explicit registered
project/worktree and capable installed runtime. It saves a random-id blank graph
and stopped placement without launching or arming an owner. Repeated open returns
one placement; creation is not automatically retried after a lost reply. Read-only
inspection and existing-placement opens remain available with an unsupported
runtime default. Inputs and replies are defined in `api/huddle/authoring.ts`.
Remote profile access is denied; remote/runtime protocols and database schema are
unchanged. Frontends must feature-detect 27.1 before using these routes.

Application **27.0** adds `huddle` to the closed session-kind enum and an optional
`huddle_id` definition identity on session projections. Old clients cannot safely
interpret that kind, so frontend and daemon require a coordinated major update.
Migration 43 retains one huddle placement per project/canonical worktree/definition
and records huddle owners in the common runtime inventory without terminal segments.
The existing create-session request still accepts only agent/terminal kinds;
huddle creation uses its separate 27.1 routes; public Start/Run remain pending.
Independent-owner adoption, lifecycle controls and host maintenance integration are tracked in
[huddle acceptance](../../docs/acceptance/huddle.md).
Agent/terminal runtime protocol 1.1 and remote transport protocol 5 are unchanged.

Application **26.23** names the UI frontend throughout current application code.
Private host-update inspect/apply commands accept canonical `frontend` version
fields and normalize the historical `cockpit` spelling on receipt. Mixed spellings
remain invalid. New clients retain the historical spelling on the private wire
so existing hosts can process exactly one request without retry or fallback.
The frontend gateway serves `/frontend/*` and retains authenticated legacy route
aliases for already-running clients. Authority and remote framing are unchanged.
Release manifests separately use format 2 with a `frontend` component; readers
normalize historical format 1, and publishers retain a format 1 compatibility asset.

Application **26.22** adds private native pane-close review dispatch and optional
`closeReviewedPane` completion. User review does not hold a command reply open.
Only a registered same-origin pane main frame can request completion; main still
checkpoints and rejects closure while dirty buffers or untitled tabs remain.
App-wide quit cancels pending review and preserves the normal reopen arrangement.
No daemon/runtime/remote message or persistence format changes.

Application **26.21** adds optional private native host-effect ownership and
notification claims. Only registered same-origin main frames can use them; main
chooses eligible windows from their existing host connection. One window runs
automatic host-update offers/polling, preferring a host window and handing over
to a detached window when needed. One app-wide owner presents desktop-update
offers, retaining ordinary React-remount dismissal state. Attention events are
claimed once per host,
preferring its focused renderer so existing recent-interaction suppression still
applies. Claims are bounded and uncertain replies never authorise another sound
or notification. Legacy status-only events have a short duplicate-delivery window;
modern unique event ids remain consumed until bounded eviction. Notification
objects live with the host's window set and route clicks through a surviving
window, resolving the target project's actual profile, preferring an existing
detached session pane, then using normal native project routing. Older shells
omit the capability and keep existing behaviour.
No daemon/runtime/remote message or recovery format changes.

Application **26.20** adds optional private desktop layout apply/observation
capabilities and a bounded renderer planning command/reply. Only a host window
can apply a profile/project arrangement. Main matches logical slots within its
registered host/profile, seals live participants, requests structure/draft planning,
stages destinations and verifies every live participant before the atomic commit.
Operation ids are observed after lost replies, never blindly replayed. Failed
sealing/planning also records a cancellation. A new destination which acquired late
edits during cancellation remains as a durable recovery window. Layout mode belongs
to the restored native working set; applying it does not rewrite client preferences.
New seeds and explicit preference changes still use the existing conversion.
The named-layout popover now uses coordinated save/load.
Recovery format 3, saved arrangement version 1 and daemon/runtime/remote operations
are unchanged.

Application **26.19** adds private renderer arrangement commands to seal an
original working set, stage an exact prepared revision, verify the mounted
presentation and adopt its durable commit/cancellation. A separate optional
`stagingArrangement` context keeps prepared renderers fenced without entering
the two-window transfer acknowledgement flow. Readiness comes from the shared
Workspace/dashboard; a missing mount acknowledgement times out. Verification
releases models again before voting, rejecting late changes. The native apply
planner/coordinator and Layouts popover integration remain pending; these commands
alone cannot commit ownership or expose named window loading. No daemon,
runtime, remote operation or recovery-format change is added.

Application **26.18** adds an optional private desktop layout-capture capability
and revisioned multi-window transaction records. Only a registered host renderer
can capture its host/profile or project; live participants checkpoint together
and resume before the capture returns. Returned projects contribute their retained
snapshot without a live renderer. The reply omits draft buffers, native placement
and transport targets. Recovery state version 3 retains prepared arrangements and
bounded committed/cancelled outcomes beside existing pane handoffs; version 2
records migrate on read. Version-2 working-set readers reject version 3; do not
downgrade a shell over these records. Preparation leaves old ownership intact; restart cancels
uncommitted arrangements. Native apply and layout-menu integration remain pending.
No daemon, runtime or remote operation changes in this increment.

Application **26.17** adds optional version-1 `window_arrangement` data to saved
layouts and their existing create/patch requests. The descriptor contains logical
window slots and pane trees only; drafts, credentials and native placement remain
outside named records. New writers must gate this field on 26.17. Every saved
arrangement retains a single-tree fallback for browsers and older clients, whose
load never creates native windows. Renames preserve the arrangement; an explicit
tree overwrite without it replaces the row with an ordinary layout. Null on PATCH
also clears it. Migration 42 leaves existing rows as single-tree layouts. No new
route, runtime or remote operation is added. Native capture/apply integration is
still in progress; the additive storage contract alone does not expose that UI.

Application **26.16** adds optional private project drag registration, drop and
live return capabilities. A single-use offer binds the registered project window;
only a host window on the same host/profile can receive its source-directed move.
The renderer releases its models before final capture, and the existing handoff
commits destination content and source closure together. Lost replies never
authorise another move. Older shells omit these controls. No daemon, runtime or
remote operation changes.

Application **26.15** exposes optional private project-window prepare/focus/route
capabilities and bounded native open/navigation commands. Main resolves the
registered sender's host and unique project owner; renderers never choose a host
transport. Project close records a durable return, while Command-Q retains open
ownership. Ordinary navigation can consume returned state through the existing
handoff. Older shells omit the capability and retain local project navigation.
No daemon, runtime or remote operation changes.

Application **26.14** adds a private project merge-planning command and an optional
returned-project flag in desktop working-set records. A closed project's retained
revision can join the existing destination acknowledgement flow without a live
source renderer. These are preparatory internals: project menus, navigation and
native close integration are not yet exposed. No daemon, runtime or remote
operation changes. Older records omit the flag; pane/tab capabilities retain their
existing behaviour. Older shells must not be relied on to consume returned-project
records, although the workspace and draft fields remain readable.

Application **26.13** adds optional native file/session drag registration, source
commands and tab merge planning through the existing window handoff. A destination
may be a pane, project or host window on the same host/profile. Tab placements add
centre insertion with an optional index. Window-scoped companion drag payloads
keep filesystem moves, archive batches and sidebar reorder actions local; only
the registered tab offer can cross windows. No document text travels in drag data,
and no daemon, runtime or remote operation changes. Older shells omit tab transfer
capabilities and retain local drag behaviour.

Application **26.12** adds optional private native pane-drag registration and drop
capabilities. A short-lived, single-use offer binds the registered source, pane
and profile. Only a live destination on the same host/profile may request its
source-directed move command; a lost acknowledgement never reissues that command.
The existing staged handoff remains responsible for ownership. Drag data contains
bounded identities and a nonce, never drafts, paths or credentials. An optional
destination project selects the visible host-window slice for a positioned drop.
No daemon, runtime or remote operation changes; older shells omit the controls.

Application **26.11** adds optional private desktop pane docking capabilities.
Destination commands return a bounded revisioned plan, remount prepared content,
and restore the original presentation on cancellation. Main validates same-host
and same-profile participants, persists the destination route with ownership,
and retires only an acknowledged source pane with no remaining tabs or drafts.
Native targets and dirty content never select transports or grant host authority.
Older shells omit these capabilities; daemon/runtime/remote operations are unchanged.

Application **26.10** adds an optional private desktop reload capability. The
registered window checkpoints its working set before native reload; ordinary
browser refresh retains its existing path. Native host refresh checkpoints all
of that host's windows, serialises with reload and drains before app quit. No
daemon, runtime or remote protocol operation changes.

Application **26.9** adds private desktop lookup and activation of a file/session
in an existing pane window. Lookup is bounded to the caller's host/profile and
activation uses the registered renderer's correlated command channel. File and
session windows reuse the existing pane handoff; the optional source route keeps
cross-project opens from changing the source's project. No daemon operation,
runtime identity or remote grant changes.

Application **26.8** adds the optional private desktop lifecycle and pane-transfer
bridges. Bounded checkpoint/resume commands retain exact-window replies. A pane
destination stages read-only content, then the source confirms its unchanged
capture before ownership commits. Transfer references bind window/profile identity;
lost replies are observed rather than replayed. These capabilities are detected
on the preload bridge and add no daemon REST/WS, runtime or remote operation.
The existing read-only observation accepts either exact transfer participant,
returning only that participant's working-set revision. Destination recovery after
a lost acceptance reply does not repeat acceptance, commit or cancellation. Source
mutation checks remain source-only; sibling windows and other profiles are
rejected. This correction adds no wire field or protocol-version change.

Application **26.7** adds shared private desktop window identities, revisioned
working-set snapshots and acknowledged transfer records. The desktop shell owns
host association and durable state; renderer identities do not select transports
or grant authority. These records add no daemon REST/WS operation and do not
change the remote or runtime protocol. Renderer window capabilities must be
detected through the preload bridge; older shells retain their existing UI.

Runtime **1.1** advertises exact Claude-owned background job attachment. The
application and remote protocols, IPC shapes and retained-state formats are
unchanged; major-1 owners remain adoptable. Before dispatching a resume that
would attach a live native job, the daemon inspects its provider requirement and
checks the exact pinned runtime's protocol. Runtime 1.0 refuses that launch
instead of starting duplicate foreground execution. Ordinary launches do not
require the capability, and installed release names are not compatibility checks.

Application **26.6** allows six-digit `#RRGGBB` project colours alongside
existing presets and null, on create, patch and project responses. Clients gate
custom project colour writes on 26.6. Storage remains the existing nullable TEXT
column; routes, authority, runtime and remote protocol versions are unchanged.

Application **26.5** allows a six-digit `#RRGGBB` value for profile settings
`hostColour`, alongside the existing preset keys and null. New clients gate
custom host colour writes on 26.5. Profile `icon_colour` already accepts bounded
strings. No route, authority or remote envelope changes; remote protocol stays 5.

Application **26.4** adds local/SSH `POST /api/worktrees/:sid/git-restore`
for one exact unstaged file. Tracked files restore from the index, preserving
staged changes; deleting an untracked file requires `delete_untracked: true`.
The host rechecks current status under the repository mutation lock and rejects
directories, conflicts and stale deletion intent. New clients gate the control
on 26.4. The remote write allowlist and remote protocol 5 remain unchanged.

Application **26.3** adds optional `known` run identity/revision (or null for no
run) to local/SSH notebook execution observation. Only callers supplying this
field may receive `{ unchanged: true }`; omission always returns the original
full snapshot. New browsers feature-detect 26.3, retain full cached snapshots
and request full observation after reconnect/invalidation. Notebook execution,
input, kernel control and remote authority are unchanged; remote protocol is 5.

Application **26.2** adds opt-in component release catalogues. Private status and
remote maintenance status accept `include_component_releases: true`; supporting
frontends/connectors request it only for opted-in reads (`?components=1`). Older
readers receive the original strict catalogue shape. `releases.components`
contains separate daemon/runtime version and platform-asset availability; the
legacy unified offer is disabled when components do not share the release tag.
No mutation authority, approval, remote framing or runtime protocol changes.
Release manifests live in GitHub assets, not in the wire authority boundary.

The unreleased application **26.1** contract also includes read-only
`GET /api/release-notes`, returning at most two installed release documents:
the running daemon and selected runtime build. The shared `releaseNotesSchema`
defines their component, version and Markdown fields. The connector permits this
public release content through its read-only allowlist; it adds no maintenance
authority or remote-envelope change. Major 26 already requires an approved daemon
upgrade from released application 25; no further major bump is needed for 0.4.0.

Application **26.1** adds local/SSH programme outcome inspection and exact explicit
read/discard actions under `/api/puddlang/:profile/runs/:id/outcomes`. Bounded
metadata lists contain no replies or native references. A disposition binds the
inspected immutable result fingerprint and exact admitted programme operation,
requires a finished run and current profile authority, and atomically records an
immutable audit while marking its terminal result consumed. Explicit reads alone
return retained reply/error text; discards and public audit events never do.
The disposition commits before response delivery and can allow reclamation even
when a read reply is lost. Repeated identical dispositions observe the same audit,
including after result reclamation; an unavailable reply is never reconstructed or
replayed. The audit does not assert delivery. Running or
unknown outcomes remain protected. Migration 040 retains one disposition per
existing operation mapping. Existing runner consumption stays running-programme
only. There is no automatic expiry, programme resume, provider dispatch or remote
connector expansion. Remote protocol 5 and runtime protocol 1.0 are unchanged.

Application **26.0** and remote **5** introduce explicit host-approved device
maintenance authority. Existing approved devices receive no maintenance grant.
Only local/SSH host controls can grant or revoke it; the encrypted remote
administration union cannot. A grant binds an approved Noise device and host
registration to a fresh grant identity. Revocation and re-grant cannot revive an
older participating lease.

The connector derives the private claim from the admitted device and host state.
The daemon independently reads the enabled registration, device approval, expiry
and exact grant on admission and maintenance checks. New bounded
`host-maintenance` private control messages expose status, host-owned preparation,
inspection, exact interruption approval/application, cancellation and online
recovery through the existing coordinator. They accept no stage receipts, host
paths, credentials or caller-selected identity. Ordinary profile HTTP/WS authority
is unchanged; connector-local `/api/host/updates` bridges to private control, and
the daemon's profile HTTP allowlist still denies that path. Offline recovery
continues to require local/SSH authority.

Remote presentation contains aggregate component versions and interruption counts,
with private stage/worker evidence, blocker paths, operation messages and release
repository configuration removed. Dedicated manual-participation child channels
bind cancellation and grant revocation to uncommitted work. Already accepted
operations survive viewer/connector loss; reconnect only observes them. Combined
preparation has a bounded five-minute request window while every host installer
stage retains its two-minute limit; this never extends the participating lease.
Release offers use the existing per-window state and a bounded remote status poll.

Update daemon, connector, remote service and browser application together across
the authority boundary. Compatible application release skew remains supported;
reconnection never upgrades or downgrades the host. Runtime protocol remains 1.0.

Application 25.20 adds optional runtime lifetime presentation (`service`,
`host_session`, `unknown`) to placement-scoped runtime inspection. Authenticated
runtime lifetime also gates daemon-update preflight; limited or unknown owners
block replacement without being stopped. Runtime-default selection is independent.
Local/SSH purge helpers add exact inspection/preparation/application records after
completed removal and separate runtime stop consent. Approval binds the removal id,
review fingerprint and fresh attempt id. A kernel boot barrier precedes deletion,
followed by a fresh dirty/unpushed worktree review and bounded deletion of exact
quarantined roots. Lost replies permit observation only. Existing host OS/SSH
authority reaches these helpers; there are no new browser routes or relay grants.
Permanent control/lock namespaces, pinned releases and recovery evidence remain.
Active purge records fence startup/installation until the completed hand-off is
archived. Remote remains 4; runtime remains the initial unshipped 1.0 contract.
Completed purge is projected through existing removal/restoration status and helper
flags. A private restoration `purge_digest` binds archived prior-boot proof and an
additional `restore-supervisor` action. Original service evidence remains unchanged;
historical ordinary restoration plans remain readable. Read-only inspection never
republishes configuration. No additional public protocol shape or flag is introduced.

Application 25.19 adds trusted local/SSH prepare/finish removal helpers and a bounded
runtime interruption review. Prepare requires explicit daemon-removal consent, records
remote disablement before service stops, then reviews runtimes under the offline
controller. The public review contains placement/runtime ids, build, terminal count,
stop blockers and an exact fingerprint; native references and pinned paths remain private.
Finish binds the removal id, fingerprint, retain/stop choice and a fresh attempt id.
Its durable receipt is written only after disposition, verified service unregistration
and controller drainage. A lost reply is inspected against that exact attempt plus the
completed removal record; a previous successful receipt cannot complete a later attempt.
No failed mutation is automatically repeated. Existing runtime stop intent prevents
replay across explicit continuation. Passive metadata gates these new helper commands;
older persistent installations cannot use legacy recursive deletion. There are no new
browser routes or relay grants. Remote 4 and runtime 1.0 remain unchanged.
The optional private `disable-remote` service action preserves older internal journals;
public removal requires it. The selected connector's host-only disable/verification
entries reuse existing profile administration. Configuration enablement and connector
startup are fenced during removal; disablement remains available for recovery.
The selected connector also accepts explicit continuation bound to the exact active
removal id, selected release and started disable action. Under existing profile writer
locks it observes/syncs disabled registrations and disables those still enabled.
Lost live replies inspect an already-persisted disabled result without rewriting it.
This host-only desired-state reconciliation adds no network shape, journal format,
lease or grant; all three protocol versions remain unchanged. Finished disable steps
are observation-only and never permit re-enablement to be silently overwritten.

Private removal service records under `installation/removal/` validate retained
service reviews, original definitions and serial action intent. They are host-only
storage, with no browser/connector request or new transport. They do not change
the application, runtime or remote protocols, and are not authority to remove runtime
files or restart a service. New journals separate unregistration into disable/reset/
delete/reload actions on systemd and deletion on launchd after its recorded stop.
Exact plans derive from the retained service inventory; mixed, reordered and
incomplete plans are invalid. Explicit continuation can dispatch planned actions
but only observe consumed ones. Older coarse unregistration records remain readable
and cannot be expanded after an attempted action. File deletion and its recovery
observation sync the owned service directory before completing the step. Public
removal/reinstallation is integrated; collection/purge and full platform acceptance
remain in progress.
A Windows home's record (stage 4 plan, S4-11) adds the service target kind
`windows`: one `daemon` service, the home's resident supervisor, named by its
logon task `Puddle <16 hex>` and owned by the user's SID, with a `supervision`
field of `task` or `detached` (POSIX records carry none). Its definition is the
task's root-folder path, and its source the task XML Export-ScheduledTask gives
(UTF-8 in base64) or, for `detached`, the marker's bytes. The process evidence
kind `windows` adds the supervisor's creation time. Its only unregistration plan
is `unregister-shutdown-daemon` (the supervisor's own shutdown) then
`unregister-delete-daemon` (the task's exact deletion, a verified no-op for
`detached`); a coarse `unregister-daemon` or a second service is invalid. Its
restoration plan is `restore-daemon` only. Purge records stay refused on Windows.
This is private storage only: no application, runtime or remote version changes.
The shared Node helper also supplies passive removal fencing for host startup and
updates. Active records block mutation regardless of whether their contents parse;
cancelled reviews are kept separately. This adds no wire shape or permission.
Private restoration records bind the completed removal review to publication/reload/
enable intent. They permit no runtime commands, selector changes, database rollback
or remote registration changes. Explicit verified hand-off clears the removal fence
for ordinary startup. These private records alone do not change the three protocols.

Application 25.18 adds trusted local/SSH helper removal inspection and explicit
service restoration, used by `puddle install daemon`. Passive selected-release
metadata must advertise compatible application 25.18 or newer before invoking
the new flags. The bounded status contains only `state` and an exact removal id
when present; original service definitions, environment values and host paths stay
private. Recorded restoration completion is not service health or runtime-adoption
proof. Restoration requests bind the exact removal id and distinguish a new attempt
from explicit continuation of an existing journal. After a lost reply, the client
inspects that exact hand-off before using existing authenticated startup/readiness.
This adds no browser route, relay permission, runtime command or new transport;
remote 4 and runtime 1.0 remain unchanged. Application 25.19 adds public removal
orchestration; full platform/provider acceptance, reference-aware collection and purge
remain open.

Protocol 25.17 adds the explicit `continue-offline` frontend update action and optional
`offline_continuation` capability. The action carries only an exact operation id/revision;
it uses the selected local/SSH transport and existing frontend browser authority/Origin
checks. It never follows automatically from a failed live request. Compatible staged
daemon metadata must advertise 25.17 or newer before invoking the pinned participating
recovery entry. Earlier staged builds retain CLI recovery but are not offered this action.

The existing private host-update request/reply envelope travels over a dedicated helper
channel whose input stays open through validation. EOF, browser/request cancellation,
helper interruption or frontend reconnection revokes uncommitted dispatch. The worker
checks participation immediately before durable acceptance; accepted independent work
continues even when the viewing request ends. Exact repeated accepted requests observe
their recorded result. No daemon lease is minted or renewed, no browser/host credential
flow changes, and no relay grant or operation is added. The capability is an offer,
not fresh admission or service-health proof. Application 25.17 is additive; remote 4
and runtime 1.0 remain unchanged.

Protocol 25.16 adds optional `observation: live | recorded` to local/SSH frontend
host-update status. When the daemon connection is unavailable, the selected
transport's existing OS/SSH helper reads the bounded operation ledger, including
the requested historical operation. Public projection still excludes private
stage/worker evidence. Browser authority is required before and after the read;
cancelled requests and connection changes discard the response. Recorded state
does not prove service health, adoption or current completion. Live mutation capabilities
are false while disconnected. No mutation falls back to this reader, and no new
permission is granted. Explicit offline continuation is added separately in 25.17.
This additive application change leaves remote 4 and runtime 1.0 unchanged.

Protocol 25.15 adds local/SSH `GET /api/sessions/:id/runtime` and
`POST /api/sessions/:id/runtime/restart`. Inspection reports the placement's current
runtime build/protocol, connected live terminal ids, installed default and either a
bounded restart blocker or an exact approval fingerprint. It omits private paths,
owner credentials, process ids and environment values. Restart carries only that
fingerprint and returns the usual Session response. It rechecks runtime identity,
placement/conversation, shell generations, selected release and request authority
before stopping, then requires confirmed clean exit before normal exact resume.
The launch path rechecks authority, placement and the selected release before
replacement intent. Lost replies are inspected, never retried; boot does not replay
an interrupted restart. New clients capability-detect this surface. Remote profile
leases and connector routes still exclude it pending explicit remote integration.
Application 25.15 is additive; runtime 1.0 and remote 4 are unchanged.

Protocol 25.14 adds optional `include_catalogue: true` to private host-update status.
Only requesting clients receive the bounded `catalogue`: running daemon version,
selected runtime default, grouped committed runtime builds (running, starting and
unavailable), read completeness and timestamped latest-stable release discovery.
This is display metadata, never compatibility, liveness or update-admission proof.
The daemon lazily starts one 30-minute poller, persisting its last attempt/result
across replacement and retaining last-known success after failed checks. Lookup
uses the shared bounded CLI/desktop GitHub helper, never downloads or activates,
and reports host archive/checksum availability separately from verified staging.
An unconfigured build performs no lookup. Host archives now embed the publishing
repository in both platform release jobs; frontend preparation obtains that source
from private host status rather than a browser field or client-side override.

Frontend status optionally carries the catalogue after capability detection.
`host-updates-changed` invalidates host-wide status viewers after release discovery
or control mutations. Profile-scoped remote leases receive neither the catalogue
nor this event, and no remote maintenance permission is added. Older status requests
retain their exact reply shape. Settings controls and window offers consume these reads;
remote 4 and runtime 1.0 are unchanged.

Protocol 25.13 adds capability-detected local/SSH `GET/POST /frontend/updates`.
GET returns daemon availability/version, supported approval/recovery actions and a
bounded public operation summary. POST accepts preparation of exact release targets,
inspection, exact-fingerprint application, cancellation and supported live recovery.
Preparation reuses the CLI's staging code and does not activate a release. The
gateway stamps its own protocol and excludes browser-supplied receipts, paths,
tarballs, commands and host selection. It strips private stage/worker evidence and
blocker target paths from replies. Browser authority and exact mutation Origin are
required. Each request opens a cancellable channel through the existing host-control
client, bounded by the original frontend connection and browser request lifetime;
revocation before host dispatch closes that lease without revoking other viewers.
Accepted host dispatch remains durable. Lost replies are observed, never retried or
sent through an offline fallback. Older compatible daemons remain usable and expose
only supported actions; old frontends return 404. Offline frontend recovery remains
unfinished. This is an additive application route,
not a new maintenance protocol; remote 4 and runtime 1.0 are unchanged.
Concurrent reads are bounded separately from mutations. Short-lived status channels
avoid consuming the long-lived viewing connection's bounded request-id history.

The private daemon/runtime contract for the standard 0.4.0 backend is versioned separately in
[`RUNTIME_PROTOCOL.md`](RUNTIME_PROTOCOL.md). Adding that contract does not change
this application's protocol or the remote protocol. Default daemon composition uses
independent terminal (including code execution) and interactive/headless agent owners,
with durable private programme-turn mappings. Detached/attached host lifetimes and
transactional daemon upgrades remain release gates. Existing REST/WS shapes are unchanged.

Private host-update shutdown checkpoints live in `installation/checkpoint.ts`. They
record accepted dispatch identity, the outgoing controller and database schema, and
bounded runtime identities/builds/committed cursors. They are internal update evidence,
not a new network protocol, client approval or a replacement-adoption receipt.
The private pinned worker record may carry an outgoing PID/controller identity for
signal-driven checkpoint selection. It never crosses a client request/response or
runtime IPC boundary and adds no authority; the accepted operation remains required.
Private service replacement evidence records the exact supervisor target, process
identity and definition digest (plus launchd's existing plist path). Configuration
contents and environment values are not copied into the update record. These fields
are internal worker state, with no application, remote or runtime wire-shape change.

Private worker records also retain explicit absent/running connector replacement
evidence: its approved process identity and supervisor definition digest. Service
records distinguish daemon and connector executable layouts, with omitted component
retaining the daemon interpretation for existing records. These fields are internal
transaction evidence, not client commands or new IPC messages; they do not change
the application, remote or runtime protocol. Daemon transactions without explicit
connector evidence cannot execute.

Passive `HOST_CAPABILITIES.json` metadata optionally records
`database_schema_version`, the highest existing SQLite migration in the daemon
build. Older files remain readable but cannot establish safe daemon activation.
Preflight binds the observed host schema into approval and the worker rechecks its
shutdown checkpoint before selection. This field is private release evidence, not
a new network shape, storage protocol or permission to restore old data. All three
protocol versions are unchanged.

Protocol 25.10 adds optional exact `interruption_approval` to host-update apply
requests and `interruption_fingerprint` to reviews. Reviews still report
`can_apply: false` and a null ordinary fingerprint when daemon-owned work needs
confirmation. Only clients advertising 25.10 receive the additional fingerprint;
older clients retain the blocked review shape. A separate apply must match both
its ordinary fingerprint and explicit interruption approval against final inspection
under maintenance. Missing consent leaves the staged operation available for review;
changed evidence invalidates approval. The client refuses this request field on older
hosts. Existing host-wide lease authority is unchanged, and no remote permission is
added. Remote 4 and runtime 1.0 remain unchanged. The private pinned worker records
the exact interruption approval alongside its preflight evidence.

Protocol 25.12 adds the explicit local/SSH recovery strategy `continue` and optional
`include_recovery: true` on status requests. Continuation dispatches an independently
supervised worker against the exact operation revision, using the existing recovery
claims and journals. Replies may expose a bounded `recovery` record containing the
attempt id, requested/accepted revisions and whether a worker consumed the attempt.
Consumption proves neither current liveness nor completion. Status replies include
this record only when explicitly requested, preserving older strict reply readers;
clients refuse both new request forms on hosts older than 25.12. The CLI can also
use its trusted OS/SSH helper when the daemon is unavailable, invoking only the
verified staged worker and inspecting durable acceptance after a lost reply.
Neither path retries uncertain dispatch. No remote maintenance permission is added;
remote 4 and runtime 1.0 remain unchanged.

Protocol 25.11 adds private local/SSH `recover` with an exact operation revision
and the strategy `verify-completion`. The coordinator fences the old dispatch,
holds execution exclusion, confirms the recorded worker process group has ended,
then uses fresh completion evidence before marking the operation complete. Authority
is checked again before that transition. Unknown lifetime evidence, live/reused groups,
partial selection and failed adoption leave recovery pending. Already-complete
operations return their recorded result; no component command is replayed. Clients
refuse the request on older hosts. This adds no remote maintenance permission;
remote 4 and runtime 1.0 are unchanged. `installation/worker.ts` also defines the
private pre-activation lifetime record, bound to operation, dispatch and worker
identities. It is not a new wire or runtime-state version.

`installation/actions.ts` defines a private, bounded worker step journal with a
fixed plan and serial planned/started/finished states. Each stop, selection and
start step records durable intent before it may mutate a component. Lost replies
retain started; finished records a returned step, not current health or adoption.
Readers bind the exact plan to operation, dispatch, worker and approval identities.
Missing journals from older workers cannot prove that a step was never attempted.
This evidence is internal to host updates and changes none of the three protocols.

`installation/recovery.ts` records at most eight private recovery dispatches per
operation. Each pins its own service/executable, fences an exact operation revision
and binds the original worker and action journal. Its nullable execution record is
atomically replaced with a unique execution id and process group before component
commands. A later recovery must fence pending jobs and establish that every consumed
group has ended; ordinary maintenance release uses the same check. These records
are host-only worker evidence, not new application, remote or runtime messages.
An optional `connector_restart` fingerprint records separate permission within a
fresh explicit recovery attempt after confirmed connector loss. It binds the approved
service and selected generation; existing records without it cannot restart an attempted
connector. This private ledger extension changes none of the three network protocols.

Protocol 25.9 adds nonce-correlated, read-only process inspection on the connector
manager's existing exclusive private host socket. Replies contain bounded process,
release and protocol metadata only; profile configuration, grants and registration
secrets are excluded. Old managers which close the socket remain unknown, never
proof of absence. Preflight corroborates exact immutable executable paths and public
release metadata, and binds stable manager identity to update approval. This adds
no encrypted remote operation or maintenance permission; remote protocol 4 and
runtime protocol 1.0 are unchanged.

Protocol 25.8 adds an optional `adoption_nonce` to exact-operation host-update
status requests. It requests a fresh private replacement observation, without
authorising activation or returning runtime details to the caller. Older status
requests are unchanged; clients check 25.8 before sending the nonce. The worker
checks the matching private receipt, current controller identity, approved generation
and both private control and authenticated HTTP authority. Evidence readers ignore
additive metadata from compatible candidates; the checkpoint digest includes all
stored fields, including those the reader does not interpret. Receipt publication
flushes SQLite before promising committed cursors. Remote and runtime
protocols are unchanged.

The same nonce request may observe an exact `recovery_required` operation with a
recorded worker identity. It refreshes private adoption evidence only; it neither resolves
recovery nor authorises execution. Older daemons which cannot make this observation
produce no matching fresh receipt and cannot establish recovery completion. There
is no new wire shape or authority for observation; remote 4 and runtime 1.0 are unchanged.

Protocol 25.7 adds bounded local/SSH host-update requests and correlated replies on
the existing private host-control connection. Existing open/renew/token semantics
are unchanged. Profile-scoped connections cannot use this host-wide surface; no
HTTP route or remote connector permission is added. New clients detect 25.7 before
sending these requests and never replay a request after loss of its control channel.

Protocol 25.6 adds `logRetentionDays` to host configuration and its patch, defaulting
to three days when omitted (zero disables age-based cleanup). New clients gate the
setting on 25.6. Retention compacts inactive bulk output while preserving the entire
replay tail and all snapshots/history needed for archived terminal restoration.
Remote protocol and operation allowlists remain unchanged.

Protocol 25.5 adds local/SSH-only GET `/api/storage` with available space/inodes,
log and database persistence health, plus optional `Session.persistence_pending`
for observed runtime status awaiting persistence. New clients gate polling on
25.5. Remote profile leases and the connector deny host-wide storage paths;
remote protocol remains 4.

Protocol 25.4 adds local/SSH-only POST `/api/notebooks/widgets` for bounded
widget snapshots and incremental comm events, and POST `/widgets/comm` for
explicit widget actions bound to an exact kernel generation. Reconnects only
observe state; writes are never replayed. Remote leases and the connector
continue to deny the notebook namespace; remote protocol remains 4.

`@puddle/shared` is the protocol package: the zod schemas in `src/` are the
single, executable description of every REST shape and WebSocket message
exchanged between the `puddle` CLI (and the UI it serves) and `puddled`. There
is deliberately no prose copy of the schema — prose copies drift. This file
only defines how the protocol is versioned. The full design is SPEC §6,
"Protocol versioning and compatibility".

## Two version numbers

- **App version** — the npm/tarball semver. Says nothing about compatibility.
- **Protocol version** — `PROTOCOL_VERSION = {major, minor}` in
  `src/protocol.ts`, reported by `GET /api/version`. This is the
  compatibility contract.

## The rule

**Same `major` ⇒ compatible, in both directions.** Everything within a major
is additive-only. When the CLI's handshake finds an older daemon `major`, it
requires explicit approval before updating it; a newer daemon tells the user
to update the CLI. There are no compatibility shims: old majors are not served.

## When you change a schema in this package

| Change                                                       | Action                      |
| ------------------------------------------------------------ | --------------------------- |
| New endpoint, new WS message type                            | bump `minor`                |
| New **optional** request/response field                      | bump `minor`                |
| New enum value that peers may safely ignore                  | bump `minor`                |
| Removing or renaming an endpoint, field, or WS message       | bump `major`, reset `minor` |
| Changing a field's type, or the meaning of an existing value | bump `major`, reset `minor` |
| Changing auth, the token flow, or the WS handshake           | bump `major`, reset `minor` |
| Comment/doc-only edits, refactors with identical wire shapes | no bump                     |

Bump the constant **in the same commit** as the schema change, update the
current-version assertion in `test/api.test.ts`, and note the bump in
`CHANGELOG.md`.

## Wire rules that keep additive changes safe

Application feature gates use a fixed introduction version, separately from the
current client/daemon major compatibility check (`supportsApplicationFeature`).
A later compatible major starts at minor zero and retains previously introduced
controls; comparing its minor against a previous major's feature floor would hide
them. This helper grants no authority and never bypasses the application handshake.
Its introduction changes no wire shape or protocol version.

1. Receivers **ignore unknown WS message types** (an unrecognised `t` is
   dropped, not an error).
2. Receivers **tolerate unknown JSON fields** — schemas use loose objects
   wherever extension is expected.
3. A newer client on an older daemon **feature-detects** against the daemon's
   `minor` and hides what the daemon cannot do; it must not fail.

## Non-bumps worth recording

- **Host recovery diagnostics (2026-11-21)**: use the existing optional blocked
  `review` in authorised `status` replies requested with `include_recovery` or
  `adoption_nonce`. Reviews retain null fingerprint, `can_apply: false`, bounded
  string-code/target blockers and truncation counts; they grant no approval.
  No schema, field type, enum or request changes. Older clients accept the existing
  shape and older workers remain conservative. Frontend projection still strips
  private targets; offline ledger reads supply no live review. Application/runtime/
  remote versions are unchanged.

- **Huddle definition foundation (2026-11-08)**: new local document/component
  schemas and graph/binding validation are preparatory only. No existing REST,
  WS, runtime IPC, session-kind or saved-tab schema changes, and no huddle
  capability is advertised. Protocol versions remain unchanged until the
  corresponding application/runtime integration is implemented.

- **Phase 6 serving switch (2026-07-14)**: the CLI took over UI serving and
  the daemon's default port moved 7433 → 7434. Verified non-wire-affecting —
  no schema changed, ports are deployment configuration (the Host/Origin
  guard has always ignored them), and the `?host=`/`#token=` boot params are
  browser-side conventions that never reach the server. `PROTOCOL_VERSION`
  stayed 5.1.
- **SSH-attached daemon fallback (2026-08-13)**: the CLI now owns the daemon's
  process lifetime through an SSH exec channel when a host reaps detached
  `nohup` children. This changes bootstrap and transport lifecycle only; REST
  and WebSocket schemas, authentication, token flow, and the protocol
  handshake are unchanged. No protocol bump.
- **Public remote signup (2026-09-21)**: remove the deployment email allowlist
  and fix registration policy to the already supported open-signup behaviour.
  OAuth verification, cookies, host authority and all wire shapes are unchanged;
  remote protocol remains 2 and daemon/frontend protocol remains 19.0.
- **Follow-clone default (2026-09-30)**: repository registration now defaults
  to the already supported empty base-branch setting, and migration 023 resets
  existing saved defaults once. Explicit empty/non-empty values, PATCH omission,
  session requests and response shapes are unchanged. This changes the default
  policy, not the meaning of a supplied value; daemon/frontend remains 22.0 and
  remote protocol remains 3.

## Private Windows supervisor pipe

The resident Windows supervisor (`daemon/src/supervision/windows/`, native Windows
port stage 2) serves `ipcPath(home, 'supervisor')`, one per home. Its contract,
`api/connection/supervisor-control.ts`, is versioned on its own (`v: 1`) and changes
neither the application nor the runtime protocol. Each connection carries one JSON
line each way, at most 128 KiB. A request is `{v, t, challenge, runtime_id?}` with `t`
one of `status`, `start-runtime`, `stop-runtime`, `runtimes` and `shutdown`, and
`runtime_id` present exactly for the two runtime verbs. The answer is
`{t: 'supervisor', v, proof, pid, created_at_ms, stopping, contained, runtimes?,
outcome?, message?}`, where `proof` is `ipcProof(home, 'supervisor', challenge)` and a
client believes nothing without it. `runtimes` lists at most 512 owners as
`{runtime_id, pid, created_at_ms, state, exit_code?}`, `state` being `starting`,
`running`, `stopping` or `exited`. `outcome` (`accepted`, `already` or `refused`)
answers the runtime verbs. A request for another version or an unknown verb is
answered `{t: 'error', proof, code: 'unsupported'}`, and a malformed known verb
`code: 'invalid_request'`, so a newer client can tell an older supervisor apart and
replacing a supervisor is always safe for its owners. `contained` is true while the
supervisor runs in a job that would end its owners with it (one that kills on close,
or one its ConPTY helper cannot show is safe), and `start-runtime` is then refused.
`start-runtime` starts a dispatched `windows` owner at most once (its
`owner-process.json`, written before the spawn, says it was started), `stop-runtime`
answers `accepted` or `already` only once the owner has exited and its consoles were
reaped and is idempotent (a reap that cannot finish, without a helper or with one that
goes silent, is retried on each later `stop-runtime` and answered `refused` with
`consoles not reaped (...)` meanwhile; a recorded owner the supervisor does not track is
answered `refused`, and `already` without a record or after retirement), and
`shutdown` closes the pipe and leaves every owner running. Nothing connects to it yet:
the daemon's selection and dispatch through it arrive in stage 2's last package.

Contract version 2 (stage 4, S4-7) makes the supervisor the Windows equivalent of the
systemd and launchd units for `puddled` and the connector. It changes neither the
application nor the runtime protocol. A version 2 request is `{v: 2, t, challenge,
runtime_id?}`, where `t` is any version 1 verb or one of `daemon`, `start-daemon`,
`stop-daemon`, `start-connector` and `stop-connector`, and `runtime_id` is present exactly
for the two runtime verbs (`supervisorRequestV2Schema`). Every version 2 answer has the
version 1 fields with `v: 2`, plus `daemon` and `connector`, each `{state, pid,
created_at_ms, restarts, given_up}` (`supervisorServiceSchema`, strict). `state` is
`stopped`, `starting`, `running`, `stopping` or `restarting` (an abnormal exit waiting out
its backoff), `restarts` counts automatic restarts since the last explicit start, and
`given_up` is set after ten failures in ten minutes and cleared by the next explicit
start. `daemon` answers like `status`. The start and stop verbs answer `outcome`
(`accepted`, `already` or `refused`, with a `message` for a refusal); a stop is answered
once the process has exited, gracefully or by its handle after 20 s. A process that still
runs 5 s after being ended by its handle is answered `refused` and stays `running`, never
reported stopped. A start that must wait for another connector manager is answered
`accepted` with a `message` saying it waits (`restarting` meanwhile), never `refused` and
then started. `supervisorServiceRequest` waits 60 s by default for a start, a stop or
`shutdown`, longer than a stop can take and inside the supervisor's own 120 s bound, and
5 s for the other verbs. A version 1 request
is still answered in the version 1 shape, without either field, and a version 1 request
for a version 2 verb is answered `unsupported`, as before. A supervisor without daemon
and connector supervision answers every version 2 request `unsupported`, so a client can
tell it apart. Clients use `supervisorServiceRequest` for version 2 and keep
`supervisorRequest` for version 1, and each refuses an answer of the other version.

The supervisor starts the release `bin\current` selects (read with `readSelector`, its
`bin\node.exe` and `daemon\puddled.mjs` checked to lie inside `bin\versions`) when it
starts, as a hidden child that is not detached, with `daemonEnvironment` and an absolute
`PUDDLE_HOME`. The daemon's output goes to the rotated `logs\puddled.out.log`, and its
pid, creation time, generation and executables to the private `daemon-process.json`
(format 1) while it runs; the record is removed only while it still names the process
that exited. The daemon is not detached, so libuv's kill-on-close job ends it with its
supervisor. Before every start, and after an exit 75, the supervisor looks for a daemon of
the home that already runs: the one `daemon-process.json` names, while its pid and
creation time still match the process table, or else the one process whose command line
is exactly a `node.exe` running a `daemon\puddled.mjs` directly under the home's
`bin\versions`. It parents that daemon rather than start a second, follows it in the
process table and stops it like its own child (then by its pid while the table still shows
its creation time); several such processes, or a table that cannot be read, refuse the
start. An adopted daemon's exit status cannot be read, so its exit counts as a crash. A
crash is restarted after 1 s, doubling to 60 s, and a selector met missing or invalid on
such a restart (an installer's change met half-way) waits out the same backoff, while an
explicit start refuses it. Exit 0 (a requested stop) and exit 75 (the home's host pipe was
already served) are never restarted. `stop-daemon` sends host control `shutdown` (application 28.72), asking again
while the daemon cannot take it yet, then ends the process by its handle after 20 s. The
connector (`daemon\connector.mjs` of the same release, with an IPC channel, its output in
`logs\connector.out.log`) runs only while `remote\supervised` exists, is never started
while something serves the home's `remote` pipe (it looks again after 30 s), is not
restarted after exit 0, and is stopped by closing its IPC channel, then with what it
started by its handle. The supervisor stays resident when its daemon exits. Its own
`shutdown` stops the connector and the daemon before its pipe closes, and owners run on.

## Private Windows installation records

The native Windows port (stage 4, S4-5) keeps install.sh's installation records on
Windows hosts. None is a wire shape, so neither protocol changes. The primitives live in
`shared/src/node/installation/windows/` and are exported from
`@puddle/shared/node/platform`.

- The selectors `bin\current` and `bin\runtime-current` are directory junctions to a
  generation directly under `bin\versions` (`<release>~<suffix>`). A change creates
  `<selector>.new-<random>`, removes the old junction with a non-recursive `rmdir`, then
  renames the new one into place, all under the install lock. Each lock acquisition first
  repairs an interrupted change: leftovers beside a selector are removed, one valid leftover
  for a missing selector is completed, and anything else refuses. A rename that fails after
  the old junction is removed is completed the same way before the publisher reports it.
  Junction targets are written, and paths compared, in their canonical spelling
  (`realpathSync.native`), so the case in which a caller spelled home does not matter.
  Readers retry a changing selector, or one Windows reports busy (EPERM, EACCES, EBUSY),
  three times 50 ms apart; a selector missing with no `.new-` leftover reads as absent at
  once. They refuse a link that is not a junction into `bin\versions`. A target naming a
  fixed-version tree without `~` reads as a fork-era home.
- The install lock is the permanent file `bin\.install-lock`, opened with libuv's
  exclusive-share flag (`0x10000000`) and never unlinked. Installers retry busy opens for
  about two seconds before refusing; the daemon refuses at once, as flock's non-blocking
  lock does on POSIX. Children do not inherit it.
- The supervision marker `supervisor` holds `task` or `detached`. It is read without an
  owner or mode check, refusing a reparse point and a file replaced between lstat and open.
- The stage receipt `.puddle-stage.json` keeps record format 1. The Windows tree digest
  hashes each entry as `[name, type, reparse, size]` with no mode bits, where `reparse` is
  whether the entry is a junction or symbolic link and a link hashes its normalised target.
  The root hashes `['', 'directory', false, null]`. Receipts are never compared across
  operating systems. With a POSIX platform the port gives install.sh's digest and bytes.

## Remote transport

`REMOTE_PROTOCOL_VERSION = 5` versions the separate service/connector/browser
contract in `src/remote/`. Its strict envelopes and Noise prologue require an
exact match; incompatible peers fail closed. Its introduction did not change
daemon protocol 18.0. Turning the existing server WS union into an equivalent
zod schema did not change that wire contract. Protocol 18.1 adds local/SSH
`/frontend/remote` administration; it does not change the remote envelope or
host-authority semantics. Older connector builds are capability-detected before
the frontend invokes their administrative commands.

Breaking changes to daemon operations exposed by the remote allowlist also
require a remote protocol bump: an unchanged envelope does not make changed
application messages compatible with a previously deployed browser build.

Remote protocol 2 removes email login from the service discovery/auth contract.
Daemon/frontend protocol 19.0 accompanies its changed pairing invitation literal
in `/frontend/remote`; host lease and operation semantics remain unchanged.
Deploy the service, browser and host connectors together.

Daemon/frontend protocol 19.1 adds local/SSH registration deletion and an optional
capability in frontend status. Older connectors keep their existing controls;
deletion is hidden and rejected until the host advertises support. The encrypted
remote admin schema excludes deletion, so remote protocol remains 2.

Daemon/frontend protocol 20.0 adds desktop-initiated registration: an authenticated
frontend polls a machine-only service endpoint with an ephemeral verifier, while
the signed-in application approves its public SHA-256 hash. This is a new token
flow, so the frontend major advances. The existing connector code redemption,
Noise envelopes, pairing and host leases are unchanged; remote protocol remains 2.
The service and application must be updated to expose the new handoff endpoints.

Daemon/frontend protocol 21.0 adds host-authenticated registration retirement via
machine-only `POST /remote/unregister`. The existing routing credential authorises
removal of its own service record only; browser Origin/cookies are rejected and
retries are idempotent. This adds an authentication flow, so the frontend major
advances. Noise envelopes, pairing and host leases are unchanged; remote protocol
remains 2. Update the service and host connector for automatic cleanup; an older
service leaves private retirement requests queued until it is upgraded.

Daemon/frontend protocol 21.1 adds `GET /api/worktrees/:sid/preview-asset`:
bounded base64 JSON for read-only remote previews. It uses the existing browse
root and host lease; the connector explicitly allowlists it. Existing operations
and remote envelopes are unchanged, so remote protocol remains 2. Update the
host daemon, connector and static app (including the sandboxed preview shell's
response CSP); newer clients hide the toggle below daemon 21.1.

Daemon/frontend protocol 21.2 adds connector-local chunked image uploads and the
optional `remote_image_uploads` version capability. New browsers check that flag
before calling `/api/worktrees/:sid/paste-upload`; older connectors retain small
legacy pastes. Each chunk uses the existing bounded encrypted request envelope,
and finish uses the existing host-local paste route. Noise, authentication and
host leases are unchanged; remote protocol remains 2.

Daemon/frontend protocol 21.3 accepts an empty `default_base_branch` on repository
creation and update to follow the clone's current branch for each new session.
At introduction, this added a previously rejected request value while non-empty
values and omitted fields retained their existing meaning (registration captured
the clone's branch; PATCH left it unchanged). Registration now defaults to empty
as described in the follow-clone default note above. Settings only offers clearing
the default on 21.3 or newer. Session requests, remote operations and authentication
were unchanged, so remote protocol remained 2.

Daemon/frontend protocol 22.0 adds an optional profile to host-control `open` and
binds that profile to every resource in the lease. Remote connectors always
request this scope; local/SSH frontend leases remain host-wide. The daemon filters
discovery and WebSocket events and checks direct session/project operations.
`/frontend/remote` requires a profile query parameter; connector administration
uses validated profile envelopes on stdin (`frontend controls 2`). This changes
authority semantics, so the daemon major advances. Remote protocol 3 accompanies
the change from host-wide to profile-only access. Upgrade the service, app,
daemon and connector together. Legacy host-wide registrations are deleted and
their approvals revoked; users register and pair each profile afresh.

Daemon/frontend protocol 22.1 adds optional `Session.detected_agent_type`: a
transient icon hint for a recognised foreground agent inside a terminal session.
It leaves session kind, account, conversation identity and status unchanged.
Updates reuse the profile-filtered `sessions-changed` event; no remote operation
or authority changes, so remote protocol remains 3. Older daemons omit the hint
and newer clients retain the terminal glyph.

Daemon/frontend protocol 22.2 adds the optional `notifications.when_focused`
profile preference (default true). Older peers retain their existing policy;
native notification delivery and its bounded result use capability-detected
desktop IPC only. Remote envelopes and host authority are unchanged.

Daemon/frontend protocol 22.3 adds the `agent-notification` WS event for waiting
and unrequested agent exits, including observed agents in terminal placements.
It shares the existing session/profile-filtered status subscription. Older clients
ignore it; newer clients use status transitions on daemons below 22.3. Remote
protocol remains 3: envelopes, authority and allowed operations are unchanged.

Daemon/frontend protocol 22.4 adds capability-detected connector-local push
subscription/test operations and private profile IPC attention signals. The remote
service adds optional `push_public_key` discovery and machine-only push operations
using the existing host routing credential; the connector binds registration to
its already-approved Noise device under the existing lease. No new authority,
token flow, handshake or strict envelope variant is introduced, so remote
protocol remains 3. Older services/connectors omit the capabilities; newer
browsers keep live notification delivery and explain why background push is
unavailable.

The daemon line in `puddle --version` may display `protocol 22.4c3`. The `c3`
reports the bundled connector's remote protocol, read from `CONNECTOR_PROTOCOL`
in the release archive (or a known historical release). It is display-only:
`PROTOCOL` remains the daemon's plain `major.minor`, and CLI/desktop handshake
comparisons never parse or compare the suffix. Unknown connector versions are
omitted rather than inferred from the running CLI.

Daemon/frontend protocol 22.5 adds optional bounded content to `agent-notification`,
validated project/session notification destinations, and capability-detected
end-to-end encrypted push previews. New browsers send a preview key only when
the connector advertises `remote_notification_previews` and the service advertises
`push_encrypted_previews`; service registration explicitly rejects those keys.
The private connector IPC retries the legacy id-only request only after an explicit
rejection. Old clients ignore optional event content; old subscriptions retain generic
push. Noise admission, remote envelopes and host leases are unchanged (remote 3).

Daemon/frontend protocol 23.0 adds local/SSH puddlang context, submission, status,
events and cancellation endpoints. Shared schemas also define runner IPC and
stdio MCP inputs. Existing authority/token flows are reused; remote profile
leases and the connector allowlist reject this namespace (remote protocol 3).
The major boundary is intentional for the puddlang rollout, despite the additive
endpoints. Upgrade daemon, CLI/desktop, and the remote connector/application to
matching daemon protocol 23.0. Existing launcher upgrade approval still applies;
puddlang itself requires an already compatible daemon and never upgrades one.

Daemon/frontend protocol 23.1 adds optional `Session.agent_mode`, optional per-spawn
Puddlang `mode` (omission retains interactive), advertised adapter modes and
bounded native turn signals under the existing per-runtime nonce. Migration 025
preserves existing placements as interactive. `pudl` requires 23.1 so older runners
cannot silently discard the requested mode. Session creation through the public
REST API remains interactive; no remote operation or authority is added. Remote
protocol remains 3 and Puddlang remains excluded from remote leases/allowlists.

Daemon/frontend protocol 24.0 renames the execution mode enum value `scripted` to
`headless` in Puddlang spawn/context and `Session.agent_mode`. This removes an
accepted value, so the major advances with no legacy wire alias. Migration 026
converts persisted placements and replaces the SQLite constraint; interactive
remains the default. Historical run source/events retain their original text.
Programmes using the old spelling must be updated explicitly.

Remote protocol 4 accompanies the renamed mode in allowlisted session responses.
Update CLI/desktop, daemon, connector, service and application together. Existing
registrations and device grants are retained; invitation/Noise admission requires
the new version. Puddlang remains local/SSH-only, with no allowlist or authority
expansion. The `scripted_turns` capability still describes automated turn support
in either mode; it is not an execution mode name.

Protocol 24.1 adds an optional bounded `subtitle` to the desktop notification
request schema. The desktop preload advertises `notificationSubtitles`; newer
renderers send a host/project title and session subtitle only with that capability.
macOS uses its native subtitle, Windows uses three native text blocks, and Linux
places the session on the first body line above the preview. Older shells and
browsers retain the session title and body. Daemon REST/WS
messages, remote envelopes and host authority are unchanged; remote protocol
remains 4.

Protocol 24.2 adds frontend-local `GET /frontend/file-manager` capability discovery
and `POST /frontend/file-manager` with a bounded absolute path to reveal. Both
require browser authorisation; POST also requires the exact frontend Origin.
Only local-host frontends advertise or invoke a file manager. SSH frontends refuse
the operation even though their UI also lives on localhost; remote browser
transports never call these routes. Older frontends return 404 and the UI omits
the menu action. No daemon or connector operation is added; remote protocol
remains 4.

Protocol 24.3 adds optional compilation-provider `action` (`compile` or `run`).
Older clients ignore it; newer clients treat omission as compilation. Code and
notebook providers reuse the existing capability/run/settings/status schemas,
with `eager: false` and explicit execution only. Their artefacts use existing
file targets. No remote allowlist, authority or envelope changes; remote
protocol remains 4.

Protocol 24.4 adds POST/PUT `/api/compilation/defaults` for profile language
commands and an optional nullable `inherited_command` on file command slots.
Existing per-file overrides remain authoritative; null language defaults retain
provider-owned source and engine selection. Newer clients show the language
picker only after confirming 24.4. Compilation routes remain local/SSH-only;
remote protocol remains 4.

Protocol 24.5 adds optional nullable project `colour` fields to project responses,
creation and updates, using the profile icon palette. Omission on update preserves
the saved colour; null restores default styling. Newer clients hide colour controls
until the host advertises 24.5. Existing project routes and authority are unchanged;
remote protocol remains 4.

Protocol 24.6 adds the local/SSH-only `/api/notebooks/kernels`, `/status`, and
`/kernel` endpoints for installed kernel discovery and explicit lifecycle
controls. Existing notebook runs retain their compilation request/result shapes
and managed artefacts while reusing a daemon-owned kernel. Newer clients hide
kernel controls until confirming 24.6. No connector allowlist or remote envelope
changes; remote protocol remains 4.

Protocol 25.0 makes programming-language execution terminal-only. Providers
advertise `terminal`, and every ordinary run launches a new terminal placement
returned in the result. Both compilation and programme execution happen in that
PTY; a successful response confirms launch, with completion and errors shown in
the terminal. There is no terminal-selection request flag or captured-output
fallback for programming languages. This changes the meaning of existing code
run requests/results, so the major advances. Upgrade daemon and CLI/desktop
together through the normal handshake. LaTeX and notebook providers retain their
previews. Compilation remains local/SSH-only, outside the connector allowlist;
remote protocol remains 4.

Protocol 25.1 adds local/SSH-only POST `/api/notebooks/environments`, optional
Python environment details in kernel status, and `select-python`/`install-python`
kernel actions. Newer clients gate these controls on 25.1; registered-kernel
controls remain available on older hosts. Selection retains incomplete environments
and installation requires an explicit action; fixed package names run through the
selected Python's pip without a shell. Installation includes the displayed Python path and rejects a changed selection. Remote profile leases and the connector
continue to deny this namespace, so remote protocol remains 4.

Protocol 25.2 adds local/SSH-only notebook `/execute`, `/execution` and `/input`
operations for bounded cell source snapshots, observable live results and exact
run/prompt input replies. New clients feature-detect interactive execution; older
hosts retain Run to Executed Copy. The existing compilation API and kernel
lifecycle are unchanged. Remote leases and the connector deny this namespace.

Protocol 25.3 adds local/SSH-only POST `/api/notebooks/intelligence` for bounded
completion and inspection. Requests use Unicode codepoint positions and existing
idle kernels only. Dedicated shell clients have unique routing identities so
assistance never consumes execution/input replies. Remote access remains denied.
