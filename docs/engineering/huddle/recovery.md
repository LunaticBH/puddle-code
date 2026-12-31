# Huddle · Activation, readouts, recovery and workers

[Back to CLAUDE](../../../CLAUDE.md)

Application 28.1 adds revision-checked `PUT /api/huddle/:profile/definitions/:id`:
one manifest/layout publication per request, under the repository mutation lock.
`huddle/definitions/save.ts` stages, rechecks captured source/authority and renames
without an intervening await. Never equate saving with activation, or retry a lost
save with a substituted digest; inspect the source first. External editors do not
participate in this lock. Use existing editor draft/conflict ownership for the IDE.
`runtime/huddle/ownership/` owns shared exact-binding and clean-retirement evidence;
import it directly from adoption, maintenance and collection. Offline removal adopts
both roles; `host/removal/runtimes/` separates their interruption reviews. Recheck
huddle activation/impact and authority inside its Stop queue before consuming intent.
Purge fencing and release collection require clean final or never-consumed evidence;
retain unresolved workers and bindings. The existing later-boot barrier still gates
reference retirement/deletion. Keep huddle source, revisions, ledger and history.
Host-update checkpoints retain each huddle's id and required contracts. Preflight,
activation and recovery require explicit candidate support from separate
`DAEMON_RUNTIME_CAPABILITIES.json`; keep historical `HOST_CAPABILITIES.json` closed.
Bind this metadata and owner role/contracts into approval. Fresh adoption inspects
huddle state and settled projection, never terminal history. Restart recovery uses
huddle launch/state readers and includes owners created after the original checkpoint.
Reject unresolved interrupted inventory; inspection never replays or rearms work.
Runtime-role metadata lives separately in `RUNTIME_CAPABILITIES.json`; huddle
selection must validate exact build/protocol/contracts/helpers and recheck the
selected generation before intent. Keep historical host capability and ordinary
runtime readers compatible. Live huddle adoption verifies pinned capabilities. A consumed
launch cannot restart without separately fenced recovery. Source publication is separate from Apply/arming;
keep accepted executions bound to their original activation through later edits.
Application 28.5 adds optional local readout declarations. Require explicit
idempotency/reconciliation/cancellation policy and runtime `readouts: 1` before
launch/Apply. Keep the inert HuddleReadout wrapper and value validation under
`puddlang/huddle/`, and durable delivery under `runtime/huddle/readouts/`.
Consume the exact invocation's delivery before evaluating project code; retain
failed/unknown outcomes without replay. Named joined inputs, source scope/revision
and idempotency key are immutable. Only acknowledged delivered receipts followed
by successful worker exit release matching completion outputs. Use the existing
worker pool and declared resource bindings. Cancellation is best effort and never
proves a destination received nothing. Application 28.6 and `readoutObservation: 1`
gate exact-owner observation through local/SSH controls and history. Reconstruct and
compare the original retained envelope/policy and captured source before invoking
only `observe`; never substitute current files or dispatch agents/events from it.
Only unknown consumed readouts in ended executions are eligible. Share worker/memory
capacity, the 30-second observation deadline and Interrupt/Stop cancellation; retain
claims until positive child exit. Acknowledged acceptance is not delivery proof;
lost replies never retry, and receipt settlement never resumes an ended graph.
Explicit reboot recovery lives under `runtime/huddle/recovery/` (application 28.15,
owner recovery-1, migration 51). Require verified boot change and retirement/state/
revision claims; preserve the old fence and ledger. Copy retained state into a new
runtime, bind one successor atomically, and interrupt running scripts before
scheduler construction. Preserve original callers for historical host operations;
never dispatch them again. IDE/CLI/MCP share the exact recorded-owner target. Do not
turn a failed or lost reply into retry permission. Same-boot fencing is described
below; native reboot acceptance remains unfinished. Application 28.16 adds owner autoStart-1
and an explicit per-run setting. Keep setting changes separate from Arm: exact
previous-value checks must preserve generation, schedules and cursors. Startup pages
unresolved owners in `runtime/huddle/recovery/startup.ts`, skips same-boot/stopped/
interrupted/archived/Stop-requested runs, and rechecks the opted-in armed intent under
recovery claims. It reuses the recovery launcher and never retries accepted dispatch.
Apply and Interrupt/Resume preserve the setting; fresh Start defaults off.
Application 28.18 adds explicit `after: "owner-crash"` recovery for Linux
systemd/cgroup-v2 owners with crashRecovery-1. Keep kernel containment capture and
proof under `runtime/huddle/recovery/containment.ts`; record before project code,
verify the same namespace/device/inode and an empty or removed cgroup under source
claims, then recheck in seed copying and replacement startup. Missing PID/service
state never proves child exit. Do not signal stored PIDs or substitute reboot-only
recovery automatically. Metadata offers are opt-in and never dispatch authority.
Application 28.19 adds automaticRecovery-1 for armed same-boot Linux owners. The
coordinator under `recovery/automatic.ts` consumes authoritative reconciler loss
notifications; do not add an agent status detector. Share automatic placement checks
with reboot startup, recheck Stop/archive/armed intent under recovery admission,
retain a three-attempt automatic budget in private recovery provenance and never
retry accepted predecessor replacement intent. Include this coordinator before the
launcher in daemon maintenance/shutdown draining. Application 28.24 adds macOS
launchd support through coalitionRecovery-1 and `recovery/containment/darwin.ts`.
Compile the read-only probe from `daemon/native/huddle/` via
`scripts/lib/huddle/native.mjs` into the pinned archive. Capture the owner's resource
coalition before project code. Refuse populated scopes; retire an empty exact service
through normal `removeRuntimeService` with its under-claim precondition, then require
kernel reaping before seed/launch. Never substitute PID absence or kill arbitrary
recorded descendants. Unavailable native evidence and detached hosts retain
reboot-only recovery. Normalize only the private serialized recovery snapshot's
WAL header before deserialize; never alter the original ledger or omit committed
WAL data. Native macOS 26.5.2 arm64 crash/queue acceptance passes; broader platform,
provider and packaged acceptance remain open.
Application 28.17 and optional triggerInspection-1 expose installed source health
and retained accepted backlog through owner `inspection/`, the existing exact
control queue and web `execution/triggers/`. Reuse existing lifecycle/status feeds;
do not add detectors or refresh subscriptions during inspection. Project no private
cursors/payloads. Per-source totals are activation-scoped; global backlog includes
older activations. Opt-in `include_trigger_inspection=true` preserves old replies.
Application 28.7 and `customTriggers: 1` gate local HuddleTrigger subscriptions.
Keep adapters under `puddlang/huddle/`, source orchestration under
`runtime/huddle/triggers/custom/`, and durable cursor/event admission in
`state/custom-triggers.ts`. Require explicit continue/fresh resume policy; use
captured closures and eight fixed source slots. Preserve scope, stable dedup ids,
atomic cursor/root/budget writes and explicit gaps. Never advance past an
unacknowledged event or infer replay from reconnect. Separate long-lived source
workers from graph concurrency while sharing host memory admission. Retain startup,
rate, pending-call, log and cursor bounds; unknown exit blocks resource release.
Interrupt/Stop/Apply fence callbacks before cancellation and await positive exit.
One adapter's gap does not fail healthy sources. Public health is opt-in through
`include_custom_triggers=true` and omits private cursors; older strict clients must
retain previous runtime response shapes. Trigger workers cannot dispatch agent
operations; file/session declarations still require resolved explicit worktrees.
`runtime/huddle/workers/` executes captured component closures in isolated children;
pin its runtime assets and preserve bounded owner acknowledgements. Unknown child
termination never permits replay. Shared agent client semantics live in
`puddlang/client.ts`; archive helper entries live in `scripts/lib/puddlang-build.mjs`.
