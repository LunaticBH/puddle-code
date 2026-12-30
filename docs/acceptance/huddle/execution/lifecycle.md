# Backlog, reboot and agent lifecycle

[Back to huddle](../README.md)

## Implemented: trigger health and accepted backlog

Application **28.17** and optional owner **`triggerInspection: 1`** add **Triggers**
to the IDE execution tray. The read-only local/SSH API is
`POST /api/huddle/:profile/sessions/:sid/triggers` with `{target}`; CLI
`pudl huddle triggers SESSION_ID --request JSON` and MCP `huddle_triggers` use the
same exact runtime/incarnation/generation/activation target. Runtime inspection
exposes `trigger_inspection: true` only with `include_trigger_inspection=true`
and supporting owner metadata. Older owners retain the existing custom-health view.

The owner observes its installed subscriptions, immutable active definition and
existing ledger records. It creates no detector, watcher, feed, cursor baseline or
new persistence format. Session lifecycle and completion subscriptions continue
using Puddle's existing status/lifecycle and native-turn machinery. Owner-wide
failures block sources; custom adapters retain their source-local gap/degraded/
closed states. Stopped/interrupted sources are inactive. Ready means installed,
not proof of external service reachability. Inspection remains available with a
failed owner or missing project source; it does not run adapters or repair them.

The global backlog counts queued/running roots across all retained activations and
unknown operations. Per-source admitted/queued/running totals and last event time
cover only the inspected activation. Built-in interval/calendar records supply
combined/skipped occurrence totals and next scheduled deadlines; one-off dates
show pending/admitted/skipped disposition, including skipped dates without an event.
These are retained accepted-work totals, not the external source's unobserved queue.
Private cursors and event payloads are excluded. A bounded aggregate over the
existing ledger avoids sending event bodies to clients. No database migration.

The shared dialog polls every five seconds only while open and focused, stops on
errors/stale targets, and supports explicit Refresh. It never retargets after Apply
or lifecycle changes; reopen to inspect the new target. Implementation is grouped
under owner `inspection/`, ledger `state/inspection.ts`, and web
`execution/triggers/`, with the existing control/service/transport boundaries.

Verification for this increment extends the existing API/CLI and interval checks:
installed/inactive health, deduplicated admission and running backlog, activation
isolation and stale-target rejection, remote exclusion, timer coalescing/skipping
and unchanged retained progress. Native UI/provider/platform acceptance remains
separate; these checks use isolated fixtures. All **18 checks across three existing
files passed**, along with shared/daemon/CLI type builds, web type checking,
scoped lint and generated authoring SDK drift verification.

## Implemented: opt-in startup after reboot

Application **28.16** and owner **`autoStart: 1`** expose an **Auto-start after
reboot** switch beside the IDE execution actions. CLI `pudl huddle auto-start` and
MCP `huddle_auto_start` share the exact `{target, expected, enabled}` request.
Inspection includes `auto_start` only when requested and supported. Changing the
setting preserves activation/generation, schedules and source cursors; stale
previous values reject without retry. It belongs to the current run. Apply and
Interrupt/Resume preserve it; Stop/Archive prevent startup, and a fresh Start is off.

`runtime/huddle/recovery/startup.ts` runs after host binding and normal agent
resume. Its 64-binding pages include unresolved huddles, verify their launch/boot
and recorded intent, and exclude archived projects/placements and Stop requests.
Only armed, opted-in predecessors from an earlier verified boot enter the existing
recovery launcher. Placement/source/storage checks surround admission; the opt-in
is checked again under retirement/state claims. A same-boot or already accepted
replacement is never launched again. This is independent of agent autoResume and
uses the existing lifecycle and notification-feed machinery.

**12/12 focused checks in three existing files pass**, including the real fixture
replacement owner, retained queued work/legacy operation identity/session cursor,
opt-out/archive exclusions, no second launch on another startup pass, exact setting
comparison and public Interrupt/Resume preservation. Shared/daemon/CLI builds and
web type checking pass. The reboot is modelled with retained state; actual OS reboot,
supervision and same-boot crash recovery remain outstanding. No production daemon
or native desktop windows were used.

## Implemented: explicit recovery after a host reboot

Application **28.15** adds local/SSH `POST /api/huddle/:profile/sessions/:sid/recover`
with `{owner: {runtimeId, incarnation}}`. Opt-in runtime inspection
`include_recovery=true` exposes the exact unresolved predecessor. The IDE offers
**Recover after reboot**; CLI `pudl huddle recover` and MCP `huddle_recover` use the
same request and never retry mutations automatically. This restores the recorded
activation rather than applying edited project source. Application 28.16 adds the
explicit auto-start setting described above.

Optional runtime **`recovery: 1`** restores a bounded copy of the private ledger
and every retained revision in a new runtime directory. Recovery requires a
verified current host boot different from the source launch's boot, all existing
retirement claims plus ledger/revision claims, and a permanent source retirement
fence. It never signals recorded PIDs or removes that fence. Migration **51**
atomically records one successor and marks the old runtime's resources ended when
preparing the new owner. A lost supervisor reply is observation-only.

The replacement checks its actual boot, source identity/fence/lineage and the
pristine seed digest before opening SQLite. It preserves activation/generation,
queue/deadlines/budgets, completed results, trigger cursors and operation receipts.
Running executions/invocations are interrupted before scheduler construction;
unsent operations are cancelled and consumed operations remain unknown. Historical
ask/spawn/resume/restart intents retain original caller identities, including
legacy intents derived from the verified source launch. Descendant owners can
observe/settle those requests but cannot dispatch them again. Recovery lineage is
bounded to 32 predecessors. Historical ledgers and source bundles remain intact.

Timers, filetree, Git, session-feed and custom-trigger controllers restore their
retained state. Session notifications reuse the existing durable feed and cursor.
Completion subscriptions retain exact native owners; an unavailable/replaced
agent, missing resource or expired cursor reports a gap/failure rather than
silently rebasing. Inspect and explicitly rearm/rebind as appropriate. Same-boot
crash recovery, native reboot/supervision acceptance and resource
measurements remain outstanding.

Focused verification: **12/12 checks in four files** pass, covering the new real
replacement-owner/worker path plus existing launcher, CLI and dispatcher cases.
The recovery fixture models earlier-boot durable state without rebooting the host;
it verifies exactly one queued execution, interrupted running work, retained session
cursor and legacy caller origin, an unknown consumed operation, same-boot refusal
and no second supervisor call after a repeated predecessor request. Shared/daemon/
CLI builds, web type checking and scoped lint pass. Real host reboot and native
supervisor behaviour have not been exercised. A recovery attempt that fails before
owner consumption retains unresolved queued state; it is not treated as an empty
clean launch that permits a fresh Start.

## Implemented: agent resume/restart nodes

Application **28.14** adds editable Resume agent and Restart agent templates.
The component's optional `lifecycle` declaration selects the stopped/live session
resolver; Start/Apply captures account, provider, mode, conversation, worktree and
any exact outgoing runtime. Optional owner **`lifecycle: 1`** requires operations-2
and spawns-1 (shared handle resolution); older owners reject these graphs.
The worker's `puddlang.resume/restart` calls use the existing bounded host-operation
queue, immutable caller origins and single-consumption claims.

`huddle/operations/lifecycle/` calls SessionService's ordinary resume and runtime
inspection/restart paths. Migration **50** retains one host attempt, restart impact
review, replacement runtime identity and readiness receipt. The launch identity
is bound inside existing runtime preparation, before supervisor dispatch. Lost
replies remain observation-only, including when no replacement is yet recorded.
Account/conversation/worktree changes and unrelated replacement runtimes are rejected.
Unlaunched attempts exclude the original placement from boot auto-resume; a later
explicit user launch supersedes that exclusion without settling the old attempt.
The returned handle can feed an exact ask or another node in the same execution.
Resumed/restarted agents keep ordinary ownership and are excluded from spawn cleanup.
Restart policy and terminal-state loss are documented in the template and authoring guide.

Focused isolated checks cover both ordinary lifecycle paths and retained results,
plus the real resume template through an independent owner, worker, dispatcher and
agent runtime. Live-provider and packaged/native acceptance remain pending.

## Implemented: execution settings in the IDE

The Settings panel edits concurrency, per-execution turn/spawn/invocation limits,
timeout, queued-event capacity, UTC daily execution/spawn limits and owned-agent
cleanup. The node inspector also edits per-node concurrency. Controls live under
`web/features/huddle/inspector/settings/` and use the existing shared graph draft,
schema validation, undo, guarded save and explicit Start/Apply flow. Accepted
executions retain their captured limits. Unsupported coalesce/drop policies remain
visible without silently changing the source; Queue is the available selection.

Web TypeScript and scoped lint pass. The existing headless editing flow now verifies
invalid limits, draft-only changes, undo/redo and persisted settings alongside its
source/conflict checks, using captured-source saves. It issues no execution request.
Full runtime recovery and native/provider acceptance remain pending.

## Implemented: durable agent-operation caller provenance

Ask and spawn mailboxes now pass their exact owner identity into intent admission.
`runtime/huddle/state/operation-origins.ts` stores an immutable format-1 record in
the existing ledger-1 generic records table, under the operation key and execution
parent, with invocation id and full runtime identity. Intent, provenance and spawn
cleanup reservation commit in one transaction. Identity/capacity failures roll back
all writes; origins count against the existing byte/record limits. Duplicate intent
cannot replace or discard an existing origin. Mutable caller objects cannot change
the saved value.

Observation and settlement resolve the original caller through the ledger. This
preserves ask scope, spawn receipts and cleanup scope after mailbox reconstruction
without granting another dispatch or completing an interrupted graph. Legacy rows
have no origin; reads/duplicate attempts never backfill one. Production currently
uses the original immutable launch identity for that fallback. Any future replacement
path must retain the verified original launch for legacy requests and must not pass
a replacement identity as their caller. No public/owner wire shape, capability,
ledger or application database version changes.

Focused tests cover durable identity after reopen, consumption and owner-loss ledger
reconciliation, alias mutation, duplicate-origin substitution, cross-placement
rejection, capacity rollback and untouched legacy rows. Reconstructed ask/spawn
mailboxes retain the original scope, reject results relabelled with a new owner,
accept original-scope settlement/receipts, retain pending spawned-agent cleanup
and refuse a second dispatch. These tests simulate reconstruction around real
private ledgers; they do not establish a replacement service's lifecycle.

Verification passes **112/112 tests in 21 files** across operation state, ask/spawn
mailboxes, exact host dispatch/receipts, owned-agent cleanup, two-agent feedback
and isolated owner/worker integrations. The seven origin tests include corrupt
format/execution/invocation/owner refusal without a legacy fallback. Shared/daemon
TypeScript builds and scoped ESLint/formatting pass. These use temporary runtimes
and fake provider adapters, not production services or real provider acceptance.

This provenance increment alone did not enable recovery. Application 28.15 now
uses it for explicit reboot recovery, described above. Same-boot descendant
fencing and native crash/reboot acceptance remain unfinished.
