# Owner recovery, integrations and delivery

[Back to huddle](../README.md)

## Implemented: native macOS owner-crash recovery

Application **28.24**, optional **`coalitionRecovery: 1`**, adds resource-coalition
containment for launchd owners. `daemon/native/huddle/darwin-containment.c` is a
bounded read-only probe, compiled into macOS archives by
`scripts/lib/huddle/native.mjs`. `recovery/containment/darwin.ts` uses the original
owner's pinned helper and exact identity/boot to capture and observe evidence.
The existing crash API, IDE/CLI/MCP action and automatic-recovery coordinator are
reused. Old agent/terminal and huddle owners retain their prior contracts.

A populated coalition blocks replacement even when the owner PID has exited. Empty
scope permits normal service retirement only, guarded again inside its existing
owner/dispatch claims. Recovery waits for kernel reaping before copying the seed;
source acquisition and replacement startup recheck it. No arbitrary PID is signalled.
Unsupported native interfaces, missing probes/proof and detached host lifetimes
retain reboot-only recovery. External effects still require their existing receipts.
See [recovery](../../../guides/huddle/recovery.md) for kernel-source references and limitations.

The real crash case also exposed a WAL snapshot issue: `db.serialize()` retains a
WAL-mode header that SQLite cannot deserialize into memory. Recovery now converts
only the complete private serialized copy's header before opening it, preserving
committed WAL contents and leaving original source files unchanged.

Verification on **macOS 26.5.2 arm64**: one native launchd huddle is killed while a
detached descendant survives. Recovery refuses until that child exits, then retires
the exact service, creates one replacement, restores queued work, interrupts the
in-flight execution and refuses a second replacement. The original script's marker
stays single. Native jobs are uniquely named and removed through the fixture's
verified cleanup; installed services and desktop windows are never used. The native
case and existing cgroup, reboot and automatic-recovery cases pass (**4 cases**).
Broader native versions/architectures, automatic native crash injection, providers,
reboot, SSH, packaging/upgrades and resource measurements remain separate acceptance.

## Implemented: private integration references

Application **28.23**, optional owner **`integrationSecrets: 1`**, adds secret-editor
parameters, a private host grant resolver under `huddle/integrations/`, and frozen
`context.secrets` values for scripts, triggers and readouts. The host file is bounded
and requires exact profile/project/huddle/canonical-worktree scope, private same-user
regular-file ownership, no symlink/extra links and stable reads. Values are resolved
at Start/Apply admission and again immediately before each worker startup. Retained
readout observation uses the same resolver after clean owner shutdown.

Only logical references enter source, revisions and bindings. Values are separate
private startup-frame fields, never environment variables, arguments or ledger rows.
Secret-bearing workers redact logs, failures, readout refusal/unknown messages and
trigger health messages before owner callbacks. Typed outputs, receipts and cursors
remain trusted adapter data: this does not sandbox project scripts. Existing workers
retain old credentials until interrupted/stopped. Host-side configuration and rotation
are documented in [integrations](../../../guides/huddle/integrations.md); there is no browser
secret-value endpoint and provider account stores are never queried.

Verification: **11 focused cases pass** across the integration-worker cases,
the existing SDK/authoring suite and one HTTP Start/Run/Stop case. They cover exact
scope, unavailable/private-file checks, rotation at startup, frozen worker values,
redacted split logs/failures/readout/trigger diagnostics, rejection before launch,
and successful independent-owner execution with references-only source/history.
The HTTP fixture uses the canonical worktree path, including macOS temp aliases.
Shared/daemon/CLI and web TypeScript checks, scoped lint and generated SDK checks pass.

Manual acceptance: configure a fake service grant on local and SSH hosts, declare a
secret parameter and use it in a custom trigger/readout. Confirm Start rejects a
missing/wrong grant, source/revisions contain only references, service authentication
works, and diagnostics stay redacted. Rotate, then Interrupt/Resume and verify the
new credential is used without replaying uncertain deliveries. Remove the grant and
verify new workers fail unavailable. Real-service/SSH acceptance remains pending.

## Implemented: worktree report readout

Application **28.22** adds **Write report** to Add node and the existing component
installation API. `shared/huddle/templates/readouts/` owns its editable manifest,
wrapper and file helper; the authoring kit includes identical files under
`templates/file-report/`. The shared catalogue preserves existing agent templates.

The component requires explicit worktree binding and a relative path. Text/JSON
outputs are bounded to 256 KiB; huddle/execution/invocation placeholders support
unique report paths. A synced temporary file is published through an exclusive
hard link and the directory is synced. Existing files are never replaced. Parent
symlinks, traversal and metadata paths are rejected. This remains trusted project
code, not a security sandbox; hard-link support is required. A crash can leave a
staging file. Filetree output exclusions must explicitly include report directories.

Delivery uses existing durable readout intent and receipts. Observation reads
bounded exact contents without writes; matching content proves desired state,
not writer attribution. Unknown outcomes remain inspectable, including through
cleanly stopped owner observation. No new lifecycle/status detector or owner
capability was introduced.

Verification: the focused real-worker case confirms concurrent publication yields
one success, preserves existing/human-edited contents, observes without creating
missing paths, rejects traversal/symlink parents and expands path placeholders.
Existing authoring-kit checks validate bounded assets and compile every shipped
script against the generated SDK plus Node declarations. **13 focused cases pass**
across those three files (the corrected compilation case was rerun separately).
Shared/daemon/CLI and web TypeScript checks and scoped lint pass.

Manual acceptance: wire Run through a text-producing node to Write report, select
a worktree, save and Start/Run. Inspect its completed receipt and created file.
Repeat against the same path and confirm a visible failure with preserved contents.
Check an uncertain delivery before and after human edits; verify it never rewrites
the report. Exercise distinct worktrees and Filetree output exclusions on local
and SSH hosts. These platform checks remain pending.

## Implemented: delivery checks after clean owner shutdown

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

Focused existing suites passed **7 cases**, covering network readout delivery and
observation, retained history, and CLI controls. The added stopped-owner scenario
uses an isolated local receiver: one POST loses its reply, the huddle stops, editable
source is removed, and observation issues one GET with the original idempotency key.
The receipt is retained in the old ledger; the execution stays failed and no owner
relaunch occurs. Live-owner and maintenance admission reject without contacting the
destination, and a known completed receipt cannot be observed again. The stopped
scenario also exercises the new CLI action through the real HTTP route; that case
passed again after CLI wiring. Shared/daemon/CLI and web type checks and scoped lint
passed. No native desktop or provider process was exercised.

Manual acceptance: after a readout with observation support reports an unknown
outcome, Stop its huddle, select its recorded owner in History, open Operations and
choose Check delivery. Refresh delivery to inspect the retained result. Confirm
that an owner/graph is not restarted and the external destination receives no
second delivery. Try loss of the HTTP response after acceptance, maintenance,
shutdown and an archived placement. An interrupted owner must explain the need for
recovery. Real-provider, packaged and native UI acceptance remain open.

## Implemented: native-confirmed feedback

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

Focused checks: **19 cases passed** across the existing operation-mailbox,
completion-state and two-agent feedback suites. The added case exercises event-first
and result-first confirmation, a mismatched turn and subscription cancellation;
it checks one retained execution, one charged turn and no second dispatch. Existing
coverage checks cursor atomicity/retention and two agents completing four asks
through shipped nodes and a bounded feedback edge. Shared/daemon/CLI and web type
checks, scoped lint and generated SDK consistency passed.
These fixtures do not establish real-provider native completion acceptance.

Manual acceptance: add Turn completed sources for two already running agents with
explicit worktrees, then Native prompt/Native review nodes selecting their respective
sources. Wire Run → prompt → review → bounded feedback to prompt, using the normal
review `complete` condition and finite round/turn/time limits. Confirm one execution
and one ask per node invocation, including after controller reconnect. Interrupt or
replace a subscription while its ask is awaiting confirmation: the wait must end,
with no resend or fresh root. Human takeover and native history gaps must fail
visibly. Existing external human turns still enter through the trigger's event
output when connected. Real-provider, SSH and packaged acceptance remain open.

## Implemented: bounded automatic Linux crash recovery

Application **28.19** and optional owner **`automaticRecovery: 1`** add automatic
recovery for armed Linux systemd/cgroup-v2 huddles. The capability requires
crashRecovery-1. Existing owners without it remain explicit-recovery-only. Reboot
recovery still requires the separate per-run auto-start preference; this path never
uses same-boot crash policy to recover a prior-boot owner.

The existing huddle reconciler emits `huddle-owner-lost` only after it has committed
interrupted owner state under retirement claims. `runtime/huddle/recovery/automatic.ts`
subscribes to that event and makes one paginated startup pass after ordinary adoption,
agent readiness and opted-in reboot recovery. It adds no agent/status detector.
One serial recovery task, 64-row pages and one bounded retry timer cover interrupted
candidates. Live/prepared owners, interrupted/stopped control intent, archived
placements/projects, retained Stop requests, missing source and unsupported/missing
containment are excluded. Shared `recovery/placement.ts` supplies placement checks
for both reboot and crash recovery. Resource admission and placement are rechecked
before launch; the launcher repeats armed intent, capability, boot, Stop and positive
cgroup proof under the existing source claims.

Automatic replacement uses the existing durable predecessor/successor transaction.
Once that intent is accepted, the predecessor is exited and cannot be dispatched
again after a lost reply. A new optional private recovery `automaticAttempts` count
is persisted in the replacement launch, validated against its predecessor and
bounded to **three** automatic replacements between explicit/reboot recoveries or fresh
Starts. Reaching the limit leaves the huddle interrupted for explicit review and
recovery; applying source or a healthy interval does not silently reset the budget.
No application database migration or agent protocol change.

The coordinator participates in daemon maintenance before launcher drain and closes
before launcher shutdown. Pause/close revoke pending admission, cancel its timer
and drain accepted work; resume scans retained state for events missed while paused.
Existing session/turn notifications, agent lifecycle, recovery reconciliation and
operation dispatch remain the authoritative machinery.

Five focused checks passed across the new coordinator case and existing reboot,
owner-loss and daemon-maintenance cases. They cover authoritative loss delivery,
reboot-policy independence, maintenance, placement changes during admission and
accepted-but-lost replacement replies, using real isolated stores/runtimes with
simulated containment/dispatch where stated. Types, lint and SDK drift checks are
recorded with this increment. Real Linux cgroup crash/automatic-replacement acceptance
remains required: use an isolated interval-triggered crash fixture to verify
three automatic replacements and no fourth, then explicit recovery to reset the
budget. Check Stop/archive during admission and daemon maintenance, and retain
proof that historical agent operations are not redispatched. macOS and detached
same-boot descendant fencing remain unfinished.

## Implemented: explicit Linux owner-crash recovery

Application **28.18** adds `after: "owner-crash"` to the existing recovery request.
Omitting `after` (including requests from older clients) remains reboot-only.
Optional runtime **`crashRecovery: 1`** requires `recovery: 1`. A supporting owner
running in its independent systemd service on Linux cgroup v2 records its kernel
scope before any project code starts. The private immutable
`huddle-containment.json` binds full owner identity, boot, exact service cgroup path,
filesystem device/inode and cgroup namespace. Legacy, launchd, detached and v1
owners have no such evidence and retain reboot recovery.

The existing recovery launcher holds launch/dispatch/owner/memory/state/revision
claims, then requires that exact cgroup to report `populated 0` or be removed from
the same verified kernel hierarchy. A missing PID, lost connection, service marker,
changed namespace, replaced group or permission error does not establish this.
Recovery does not kill processes or restart a service to manufacture evidence.
It keeps the permanent old-owner fence and existing single predecessor/successor
mapping. Both seed copying and the replacement owner recheck the retained proof.
The existing copied-ledger recovery interrupts in-flight scripts, retains pending
roots and trigger cursors, and observes historical agent operations without replay.
No database/ledger migration or new agent lifecycle implementation is needed.

The IDE offers **Recover after crash** only when opt-in runtime inspection
(`include_recovery=true&include_crash_recovery=true`) returns
`recovery.crash_recovery: true` from matching retained Linux containment metadata.
The offer is not proof of descendant exit; dispatch rechecks under claims.
CLI/MCP use `{owner, after: "owner-crash"}` and require host 28.18 for explicit modes.
Old runtime inspection replies omit the new field. Source and recovery logic stay
under `runtime/huddle/recovery/`, sharing existing scope and lifetime controls.

Focused checks exercise capture, refusal while a descendant remains populated,
empty/removed acceptance, identity/boot/namespace rejection and missing-proof
refusal, alongside the existing reboot/queued-work/no-replay and CLI paths.
All **three focused checks passed**, alongside shared/daemon/CLI type builds,
web type checking, scoped lint and generated SDK drift verification. Kernel
observations are simulated by bounded filesystem fixtures on this macOS host. Real systemd/cgroup-v2 crash acceptance remains required: run a node with a
child process in an isolated installed service, kill only that huddle owner, verify
recovery refuses until its cgroup is empty, then observe exactly one replacement,
unchanged queued roots and no second agent dispatch. Also test lost recovery replies.
Application 28.19 adds bounded automatic Linux recovery as described above;
Application 28.24 adds macOS launchd coalition fencing as described above; detached
host-session lifetimes retain reboot-only recovery. Arbitrary external service requests are external effects; cgroup
containment is not a sandbox against deliberate process migration.

Kernel semantics: [cgroup-v2 populated state](https://docs.kernel.org/admin-guide/cgroup-v2.html)
and [systemd control-group termination](https://www.freedesktop.org/software/systemd/man/262/systemd.kill.html).
