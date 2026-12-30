# Huddle · Owners, placements and session events

[Back to CLAUDE](../../../CLAUDE.md)

Follow [the Huddle contracts](../../../SPEC.md#4-session-state-machine) and record
tests and open gates in `docs/acceptance/huddle/README.md`. Definitions live separately
under `.puddle/huddle/<random-hex-id>/` in the explicitly declared worktree. Shared
graph/value/binding validation lives in `shared/src/huddle/validation/`; keep it
data-only and do not infer runtime support from the existence of document schemas.
Reuse SessionService/runtime controls and existing status/turn observations for
huddle agent lifecycle nodes and triggers. Do not build another lifecycle manager
or status detector. Prioritise finishing features with focused existing checks.
Agent resume/restart nodes declare `lifecycle` and require lifecycle-1 owners;
`huddle/operations/lifecycle/` uses SessionService and migration 50 launch attribution.
Retain original intent and impact review; never repeat an uncertain lifecycle call
or adopt its replacement into spawn cleanup. Worker APIs return same-execution handles.
`runtime/huddle/state/` retains a separate private ledger with atomic cursor,
activation and operation records. Never reset dispatch consumption after a lost
reply, and reserve outcome storage before external work. Ledger recovery assumes
the lifecycle caller has fenced outgoing workers; it is not process-death proof.
`runtime/huddle/execution/` routes captured graphs with durable correlated joins;
never join different root events, event emissions or feedback activations, or
acknowledge fan-out before every downstream admission commits. The scheduler
records routing failures and cancels dependent work. `runtime/huddle/owner.ts`
composes an independent process with private control under `transport/`, sharing
runtime claims, host memory grants and lifetime checks. Public lifecycle
admission is exposed through the routes below; attach/ask dispatch now shares
the ordinary runtime turn service.
Do not infer support for an operation from entry-point existence.
Runtime protocol 1.2 adds a separate native-turn source under
`runtime/state/native-turns/`; keep it independent of ordinary event acknowledgement.
Retain exact hook identities, segment/placement scope and immutable ask context.
Do not infer completed turns from idle status or borrow attribution from a later ask.
Retain bounded attribution for asks ended before hook acknowledgement; delayed
starts must not become external input, even after attribution capacity is exhausted.
Bound records/pages, charge retained/write memory and expose gaps/pending persistence
without killing unrelated PTYs. Hook-based interactive and headless controls report
observations. Headless command keys are invocation correlations, not provider-issued
ids; bind native identity before publication and require result plus exit 0 for success.
Failed binding must keep later asks unavailable. Codex source observation lives in
`agents/codex/turns/`; preserve exact RPC attribution through early events/cancellation.
Its owner uses trusted in-process lifecycle delivery and per-frame observation progress
to keep segment scope ordered through batched native messages and capacity retries.
Legacy loopback delivery cannot advertise this source. Huddle completion-node delivery
inspects provider availability as well as protocol support.
Application 27.0 adds the closed `huddle` session kind. Migration 43 and
`db/stores/huddle/placements.ts` retain one immutable placement per
project/canonical worktree/definition. The common runtime inventory records its
role/capabilities without a terminal segment; preserve ordinary launch fingerprints
and compatible runtime control. Application 27.1 exposes local/SSH inactive authoring
through `huddle/control/service.ts` and `http/routes/execution/huddle/`. Require
explicit registered project/worktree roots, recheck request authority and selected
runtime support after async work, and never arm or launch during create/open.
Source publication may outlive a failed placement insertion; retain it for
discovery/open and never retry creation after a lost reply. Existing placement
opens and read-only inspection do not require a capable current default. Deny
remote profile leases. Callers must check scope and runtime support before new
placement intent; keep huddles out of ordinary session
creation, PTY controls and runtime restart. `runtime/huddle/controller/` supplies
role-aware discovery, observation and retirement. Keep huddle clients separate
from PTY clients under the existing controller claim. Persist observation versions
before notifying; project session status/cursor atomically and never replay work
on reconnect. Include this projector in maintenance pause/drain. Only exact clean
exit plus launch/owner/memory claims releases ownership; a crash retains unresolved
resources and never enters ordinary auto-resume or onboarding. Selected-daemon
startup uses `host/startup/huddles.ts` to check retained requirements read-only
before service mutations and after asynchronous supervisor probes. Bound the
inventory and per-row contract bytes, use passive metadata, and never migrate or
replay work during inspection. Compatible startup remains available for interrupted
owners' inspection/recovery; it is not proof that they recovered.
CLI removal review/help names huddle triggers and scripts alongside agent/shell work.
Keep retention distinct from Stop: zero live terminals does not mean an idle huddle.
`RuntimeLauncher.launchHuddle` shares ordinary launch admission and supervision,
requires an installed capable release, validates captured activation before intent
and observes uncertain dispatch without fallback. `runtime/huddle/lifecycle/` owns
the role-specific preparation; `controller/controls.ts` serialises exact-owner
Apply/Arm/Run/Interrupt/Stop. Apply/Arm/Run/Interrupt require an inspected owner and
activation through `controller/observations.ts`; compare inside the queue and
recheck authority/Stop synchronously at dispatch. Copy queued inputs. The internal
`records` method binds one live owner and validates bounded history pages through
`controller/history.ts`; ordinal cursors enumerate rows, not outcome updates.
Refresh earlier pages for changed outcomes. Application 28.2 exposes local/SSH
lifecycle and history through `huddle/execution/` and `http/routes/execution/huddle/`.
Start/Apply use `HuddleService.withSnapshot` under the repository lock and require
an inspected saved digest. Rearm retains the current activation. Public schemas
explicitly project owner/ledger data; never return private launch evidence or
operation inputs/targets. Recheck declared worktree bindings after async admission.
The installation event id in `huddle-host.json` is not authority. Full agent lifecycle
bridges and offline readout reconciliation remain pending; unsupported execution is rejected before launch.
Migration 48 adds `huddle_runtime_spawns`; host admission lives under
`huddle/operations/spawns/`. The private `sessions/creation/caller.ts` hooks record
placement and exact runtime consumption inside existing store transactions. Never
use synthetic puddlang runs or follow a later runtime in the original placement.
Keep ordinary programme fingerprints unchanged, reject combined caller authority,
and recheck account/owner scope before preparation. Retain consumed mappings under
bounded admission; do not evict them to permit another spawn. Boot must exclude
unbound huddle spawn placements from automatic resume. The durable stop flag is
intent, not exit evidence. Migration 49 retains readiness receipts and one consumed
stop attempt. `spawns/service.ts` shares normal session creation, exact native-control
inspection and queued runtime stopping. Persist readiness before returning it;
historical results never imply a currently usable agent. Check exact runtime identity
and placement before readiness/cleanup. Consume cleanup in the queued stop review,
never resend an uncertain stop or follow a replacement placement.
