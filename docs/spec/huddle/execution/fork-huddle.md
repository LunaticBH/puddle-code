# Huddle additions (fork)

Fork additions to the [specification](../../../../SPEC.md). Each part names the SPEC section it extends. Upstream's topic files hold the base contract.

## Huddle orchestration (implementation in progress)

Extends SPEC §4.

**Folder trust before huddle spawns (application 28.99, artifacts and schedules A5).**
A node that binds an account and a worktree may spawn a chat on that account in that
folder. An agent that asks once per folder and account whether to trust it would hold
such a chat at its question until the 120 s readiness deadline and fail the run. So
Start and Apply, which run while the owner is present, check every such pair whose
agent has folder trust hooks (§5 "Folder trust", `huddle/execution/folder-trust.ts`).
A node whose `mode` parameter, as the Spawn agent template declares it, resolves to
`headless` is not checked when the agent's hooks say a headless launch does not ask
(`asksHeadless: false`, which Claude Code's adapter sets because print mode skips the
question). A node without that parameter may spawn either way and is checked. An agent
whose hooks lack the capped read refuses with 409 `huddle_execution_unsupported`, since the
spawn-time read could never pass. The check reads only and runs after the bindings and the storage admission. When the
account already accepted the folder, nothing happens. Otherwise the source is the one
artifact chats use: the most recently active logged-in account of the same agent in the
profile whose recorded answer accepts the folder, each record read within the 4 MiB cap.
No source refuses with 409 `huddle_folder_trust_required`, `details` `{reason: "no_source",
account_id}` and "Open a chat in this project on <label> once and answer the trust
question." An account that may be in use is never written and refuses with `reason:
"busy"` and "Puddle cannot record folder trust for <label> while it is in use. Answer the
trust question in a chat on <label>, or try again when it is idle." The carry itself
comes after every other refusal and decides again in the tick of its write. Start hands
it to the launcher as its pre-intent step, which runs after the launcher's own admission
refusals and just before the owner's `launch.json` and prepared binding. Apply runs it
just before it publishes its revision. At spawn time
(`huddle/operations/spawns/service.ts`) the host only reads the spawn account's own
answer through the capped read and never carries. Anything but an accepted answer, a
config folder Puddle did not create included, fails the spawn before any session row or
spawn mapping exists with "Folder trust for <label> is missing. Open the schedule and
press Resume to record it." A headless spawn of an agent that does not ask there is not
checked. That is a definite refusal, so the run fails and nothing is
created later for it. An agent without folder trust hooks is not affected.
**Skip permissions on huddle spawns (application 28.100, artifacts and schedules A6).**
A node parameter may use the `permissions` editor, a boolean. When it resolves to true,
the agents the node spawns skip permission questions. Start and Apply resolve it as a
resource binding (`huddle/execution/resources.ts`) and check every account the same node
binds with the rule every launch uses (§11, `sessions/skip-permissions.ts`): the adapter's
`skipPermissions` capability, the profile's `allowSkipPermissions` and the account's
`skip_permissions_default`, in that order. The first that refuses answers 409
`huddle_skip_unavailable` with `details` `{reason, account_id}`, `reason` `adapter`,
`profile` or `account`. A node that binds no account answers `reason: "no_account"` with
no `account_id`. The check reads only, before anything is written, and admission repeats
it after the storage wait. False or an absent parameter changes nothing. The binding is
retained as `"true"` or `"false"`. A graph with the editor needs runtime `spawnOptions` 1
or later (with `spawns: 1`) at launch, Apply and owner admission. Apply to an older owner refuses
with `huddle_execution_unsupported`. A script asks with `skip_permissions: true` on
`puddlang.spawn`. The owner admits it only when the node binds a `permissions` parameter
to true and then sends the private spawn request with `skipPermissions: true`. The field is
absent otherwise, so other spawns keep their intent and receipt. The host's spawn authority
(`huddle/operations/dispatch/authority.ts`) accepts `skipPermissions: true` only from an
owner that advertises `spawnOptions` 1 or later and for a retained node that declares a
`permissions` parameter. At spawn time the host checks the three gates again before the sign-in check and fails the run before any session
row or spawn mapping exists with "Skipping permission questions is no longer allowed for
<label>. Open the huddle and apply it again to review the setting." It then creates the
chat with `skip_permissions: true`, which `SessionService.create` checks once more, and the
spawn mapping is recorded only when the created session's stored choice matches the request.
The chat keeps the choice like any other chat, so a resume launches it the same way while
the gates stay open. A standalone puddlang programme refuses `skip_permissions: true` with
400 `skip_permissions_unsupported`.
**Model and effort on huddle spawns (application 28.107, peer agents X6).** A node
parameter may use the `model` editor (a model name, `agentModelSchema`) or the `effort`
editor (one of `low`, `medium`, `high`, `xhigh`, `max`). Start and Apply resolve each as a
resource binding (`huddle/execution/resources.ts`) and retain the value itself. A value
that is not a model name or an effort answers 400 `invalid_launch_options`. A node that
sets either and binds no account answers 400 `launch_options_unsupported`, "A model or
effort needs an account in the same node". Every account the node binds is then checked
with the checks of a start (`checkLaunchOptions`, Model and effort in §5): an agent
without a catalogue answers 400 `launch_options_unsupported`, an effort outside the
agent's list for the model 400 `effort_unsupported` with `details.efforts`, and a selected
runtime release that does not name the agent 409 `launch_options_unsupported`. The check
reads only, before anything is written, and admission repeats it after the storage wait,
reading the release again. An unset parameter changes nothing. A graph with either editor
needs runtime `spawnOptions: 2` (with `spawns: 1`) at launch, Apply and owner admission,
and Apply to an owner with `spawnOptions: 1` or none refuses with
`huddle_execution_unsupported`. An owner with `spawnOptions: 1` still runs a graph that
only skips. The gate reads the editors a component declares, not the values a node sets:
an owner below `spawnOptions: 2` cannot parse either editor, so the Spawn agent template
needs it even with both unset. A script passes `model` and `effort` on `puddlang.spawn`.
The owner admits each only when it equals a binding of that editor in the node, and sends
it in the private
spawn request. Both fields are absent otherwise, so other spawns keep their intent and
receipt. The host's spawn authority accepts them only from an owner that advertises
`spawnOptions: 2` and for a retained node that declares that editor. The host passes them
to `SessionService.create`, which checks them once more before any row exists and stores
them as the chat's `agent_model` and `agent_effort`. The spawn mapping is recorded only
when the created session's stored pair matches the request. Every later launch of the
chat, a resume included, reuses the stored pair. The Spawn agent template declares both
as optional parameters. A spawned chat gets no peer grant whatever it chose (§6, Agent
peer routes).
**Unattended launch environment (artifacts and schedules A7).** A chat a huddle spawns is
created with `sessions.unattended` set (fork migration F07, never on the wire). While it is set,
every launch of the chat puts the adapter's optional `unattendedEnv()` values into the
launch command's env: the spawn's own launch, an auto-continue switch or continue, a boot
auto-resume, a huddle lifecycle resume and a runtime restart. The owner merges the command
env below the adapter's `env()`. Claude Code's hook returns `CLAUDE_CODE_ARTIFACT_AUTO_OPEN=0`,
so a run never opens a browser page after a publish. The hook's names must be disjoint from
the adapter's `unsetEnv`, prefix entries included. The owner's own input ends the mark for
good: his first input to the chat's agent terminal that `ownerTyped` counts (one keystroke
is enough, terminal replies and focus reports are not, and typing in an extra shell is not
input to the chat), a permission prompt answer, or his explicit Resume
(`POST /api/sessions/:id/resume`). Input clears it before the input is forwarded. A failed
clear (a full disk, a closing database) never stops the keystroke or the answer: the mark
stays, only the error's name is logged, and the next input that can write clears it. The Resume
launches without the values and clears the mark at its last step before durable launch
intent, so a refused Resume keeps it. A running agent keeps the environment it launched
with until its next launch. A switch by hand keeps the mark. The mark follows an exact native
switch with the rest of the runtime state. No runtime protocol or capability changes:
every independent owner already merges the command env. The legacy backend does not add
the values, since a huddle spawn needs an independent owner.

Explicit `stop-completed` (application 28.101, runtime `completedCleanup: 1`, artifacts
and schedules A8) requests cleanup when an execution completes, in the same ledger
transaction, and releases it when an execution fails, times out, is interrupted or is
stopped. Its spawn page operations carry `policy: "stop-completed"`. The host waits,
at most 30 s, until the agent's current attention is claimed for delivery, because a
stop request suppresses the notification. Then, with nothing awaited before the stop
is requested, it sends `spawn-cleanup-release` instead of stopping when the chat's
unattended mark is gone (the owner took it over) or when automatic continue is on and
an open limit of the runtime is undecided or its switch is under way. Otherwise it
stops the exact runtime as `stop-owned` does and marks the spawn mapping
`completed_stop` (fork migration F08). That stop does not hide the limit or withdraw a
pending second decision (K13), and the chat's extra shell exits do not count as the
owner's use. The second decision waits while such a stop is under way and relaunches
the exited chat at the reset. With automatic continue off, a limited chat of a
completed run is stopped like any other, and its limit and "Continue on" still show.

The optional huddle capability `quietPaging: 1` (application 28.102, artifacts and
schedules A9) keeps the shared dispatcher's work flat as an owner's history grows.
The private `operation-page`, `spawn-page` and `lifecycle-page` requests accept an
optional `unsettled: true`. The owner then returns only prepared, dispatched or
unknown operations, and on the spawn lane also spawns whose cleanup is pending. It
reads them through the ledger's state index, so settled rows cost nothing. An owner
without the capability refuses the flag, and the daemon never sends it to one. Sweeps
still start at cursor 0, because a row keeps its ordinal when a later write changes
it. Within a sweep the cursor resumes across scans and project changes. Completed
asks still need a host acknowledgement after a lost reply, so the first sweep after
attach, after a maintenance release and after a lost settlement reads the full ask
lane. A completed ask whose acknowledgement fails, for example on a busy database,
counts as open work and makes the next sweep read the full ask lane. It is retried
on the next owner or project change, not at once, so a lasting refusal cannot loop.
A project change wakes an owner only when its last sweep left open work, a
task is running or its observation version moved since that sweep began. An ordinary
chat event in the same project therefore causes no owner page call. Owners without
the capability keep the earlier full sweeps.

Application 28.103 (artifacts and schedules A11) adds the latest run read, local/SSH
`GET /api/huddle/:profile/sessions/:sid/runs`. It answers `{latest: {session_id} | null}`:
the newest chat any owner of the huddle placement spawned, by the chat's creation time.
Archived chats are skipped. The daemon reads only its own spawn mappings
(`huddle_runtime_spawns` joined to the owner's `runtime_bindings.launch_session_id` and to
`sessions`), starting from the project's chats by index and reaching each mapping and owner
by key. So the read needs no owner connection, history page or ledger copy, and it works
for a stopped or archived huddle. It requires the same profile and placement authority as
the other huddle routes, refusing another profile, a placement that is not a huddle and a
remote lease.
