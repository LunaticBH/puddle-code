# Huddle compatibility and crash recovery

[Back to SPEC](../../../../SPEC.md)

Migration 44 adds
`huddle_stop_requests(runtime_id, session_id, requested_at)`; consumed Stop is
observed after a lost reply. Existing session kill/archive delegates to huddle Stop
and cannot archive unresolved ownership. Automatic service cleanup retains
interrupted huddle resources. A fenced attempt that never consumed its launch can
retire without inventing an executed result. Role-aware daemon discovery now adopts
both owner kinds under one controller claim. Bounded owner invalidations trigger
inspection and atomic coarse status/cursor projection; idle owners are not polled.
Armed huddles remain `running`, stopped owners project `exited`, and interruption
or failure projects `interrupted`; detailed executing/control state remains private.
Pause/drain covers huddle projection. Clean retirement requires exact final state
and all launch/owner claims; crash loss retains unresolved resources and never
enters ordinary auto-resume/onboarding. Host-update preflight, checkpoints and
adoption/recovery now preserve explicit huddle identity/contracts. Candidate
`DAEMON_RUNTIME_CAPABILITIES.json` declares daemon adoption support separately
from runtime execution metadata, without changing historical host capabilities.
Activation and restart recovery refuse unsupported huddles, including owners
created after the original checkpoint. Fresh adoption verifies huddle state and
settled projection under the new controller without replay. Offline host removal now adopts huddles and rechecks their activation/impact
inside the Stop queue. Shared `runtime/huddle/ownership/` validation gates purge
fencing and release-reference retirement on clean shutdown or never-consumed
intent; unresolved bindings keep their pins. The existing later-boot barrier
still applies and reference retirement retains definitions, revisions and ledger.
Selected-daemon startup checks bounded retained huddle requirements against
explicit daemon support before service mutations and again before dispatch,
without migrating SQLite or replaying owner work. A compatible controller can
start for interrupted owners' inspection; this does not certify recovery. Native
supervision and reboot acceptance remain unfinished. Contracts, bounds, verification and unfinished
work are recorded in [huddle acceptance](../../../acceptance/huddle/README.md); the complete
design is in the [original design](../../../history/huddle/README.md).
Application 28.17 and optional owner triggerInspection-1 add a read-only trigger
report through IDE/CLI/MCP. It observes existing subscriptions and ledger progress,
including accepted backlog and timer coalescing/skipping, without adding lifecycle
or status detection. Per-source counts cover the exact inspected activation;
global backlog includes older activations. Ready means installed, not external
reachability. Missing source or owner failure does not prevent inspection, and
stale targets cannot follow replacements. Public capability projection is opt-in;
no ledger/database migration or agent runtime protocol change is needed.
Application 28.18 adds explicit same-boot recovery for Linux systemd/cgroup-v2
huddle owners. The owner records its exact kernel containment before project code
starts. Under existing retirement/state claims, recovery requires the recorded
group to be empty or removed on the unchanged boot/hierarchy/namespace. The seed
and replacement recheck the same provenance. No PID absence or marker substitutes,
and recovery never signals unconfirmed processes. Existing copied-ledger recovery
preserves queued work/cursors and never replays historical agent operations.
`after: "owner-crash"` is explicit; omitted mode remains reboot-only. The opt-in
UI offer is metadata, not exit proof. Application 28.19 and automaticRecovery-1
add automatic recovery for armed same-boot interrupted Linux owners through existing
owner-loss reconciliation. One serial paginated coordinator shares reboot placement
checks, excludes Stop/archive/inactive intent, rechecks admission and drains before
launcher maintenance/shutdown. Retained automaticAttempts permits three consecutive
automatic replacements; explicit/reboot recovery or fresh Start resets the budget. Accepted
replacement intent is observation-only after lost replies. Reboot auto-start remains
separate. Application 28.24 adds coalitionRecovery-1 for macOS launchd owners.
The pinned read-only native helper captures the owner's kernel resource coalition
before project execution, verifying its same-user parent and launchd ancestry.
Recovery retains original identity/boot/coalition provenance. Populated scopes
block recovery, including detached descendants. Empty scope permits normal exact
service retirement only, with a fresh precondition under retirement claims; the
kernel must then report reaping before source acquisition, seed copying and new
owner startup proceed. Existing automatic recovery shares this path and budget.
No new status detector or agent lifecycle is introduced. Unsupported native probes,
missing proof and detached host lifetimes retain explicit reboot-only recovery.
Original source WAL files are never modified: normalize the private serialized
snapshot's journal-mode header before opening it in memory. Native macOS 26.5.2
arm64 verifies a real owner crash, surviving detached child, refusal before child
exit, one replacement and preserved queued work. Other platforms/versions, reboot,
provider and packaged acceptance remain open. See `docs/guides/huddle/recovery.md`.
