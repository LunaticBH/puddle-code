# Implementation snapshot from November 2026

[Back to huddle](README.md)

Status: implementation in progress, 2026-11-08, following the user's instruction
to implement this roadmap. Phase 0 has shared document contracts, graph/binding
validation, data-only source discovery/capture, event/delivery contracts and an
internal node execution boundary. Phase 1 has the private execution ledger and
durable graph routing with correlated joins and bounded feedback, plus isolated
captured-source script workers, retained revisions/activation and a manual scheduler
in an independent owner process with private authenticated control, explicit
runtime-role metadata and pinned capability checks. Phase 2 has the third session
kind, immutable application placement and common runtime inventory role, with
application protocol 28.33. Local/SSH inactive creation, discovery, inspection and
placement opening now have sidebar creation and a graph pane with manifest
editing, shared source/layout drafts, settings, undo and file-conflict review.
Pointer/touch and keyboard node movement, position settings, pan and fit controls
and direct socket connections are implemented. Graph camera, node/edge selection
and graph/list mode now use scoped private view persistence through browser reload,
same-window tab moves and desktop recovery/transfer snapshots. Viewport culling now
preserves crossing wires, selection, focus and gestures, with a measured 256-node/
1,024-edge browser fixture. The IDE now exposes saved-source
Start/Apply, manual Run, Interrupt/Resume/Stop and live execution history. Daemon
adoption/projection now observes independent huddle owners alongside ordinary
runtimes, including across isolated daemon replacement. Pinned production launch
and exact-owner controls now integrate with session kill/archive. Local/SSH APIs
now admit saved-source Start/Apply, reviewed Rearm/Run/Interrupt/Stop and bounded
live-owner history. Native supervision and the initial provider lifecycle nodes are implemented; broader native/provider acceptance remains open. Selected-daemon startup checks retained huddle contracts read-only
before service mutations, while allowing compatible controllers to inspect
interrupted owners. Offline host removal, purge fencing and release
collection now recognise huddle ownership and clean shutdown evidence. Host-update preflight, shutdown
checkpoints and fresh adoption/recovery now preserve huddle contracts alongside
ordinary owners.
Revision-checked single-file source saves now reject detected concurrent edits;
the graph UI currently shares ordinary editor conditional file saves. Application
28.11 adds exact captured-source reads and text-preserving digest-checked saves,
with CLI/MCP support and response verification. Full-capture digest integration
with IDE drafts/conflicts/window recovery and retained graph view state are now
implemented.
Internal queued Apply/Arm/Run/Interrupt now require the inspected owner and
activation, preventing stale views from dispatching against a replacement.
Bounded live-owner history reads validate execution/node/operation records;
application 28.2 exposes explicit public projections. Application 28.12 adds recorded-owner discovery and retained execution/result history
without connecting or restarting an owner. Application 28.13 adds recorded activation and historical source inspection without
a connected owner, with exact saved comparisons through CLI/MCP. Application 28.10 now exposes exact active
revision/source/binding inspection and saved-versus-active comparison through the
IDE, CLI and MCP. Retained inspection works after project source deletion while
the owner remains connected. Host-side exact agent-turn admission now shares
the ordinary dispatcher, with schema-45 huddle caller identities and owner receipt
retention. The private owner mailbox now connects script attach/ask calls to
durable intent, single-consumption claims and exact-result settlement, with an
optional runtime capability. Production daemon dispatch and Start/Apply now admit
declared session bindings and attach/ask scripts on operation-capability-2 owners.
Migration 46 retains exact cancellation intent. Editable Prompt agent and Review
agent templates now materialise project-local source, with worktree/session selectors,
prompt substitution and bounded feedback settings. An isolated two-agent test verifies
reply exchange and approval exit. Migration 48 now records huddle spawn placement
and exact runtime consumption through the existing session/launcher transactions;
undispatched spawns are excluded from automatic boot resume. Migration 49 and the
host spawn service now retain exact readiness outcomes and consume one guarded
cleanup attempt. The owner-local spawn outbox now retains single-consumption claims
and returns execution-scoped handles after durable readiness settlement; isolated
node/agent workers verify spawn-to-ask composition. The independent owner now
serves private spawn messages behind the optional `spawns: 1` capability, with reconnect
and interruption checks. Production dispatch now scans both operation queues,
observes retained creation across controller replacement and drives the subsequent
agent prompt. Start/Apply now resolve and recheck explicit account/provider/project
resources alongside registered worktrees, rejecting unsupported owners. Durable
owned-agent cleanup now handles Interrupt/Stop and failed/deadline executions,
retains pending cleanup across controller loss and waits for exact exit before Stop
completes. Each execution captures its cleanup policy; explicit `retain-owned` leaves
its agents running. Application 28.8 adds the editable Spawn agent template and
project/worktree/provider/account selectors. Runtime metadata now advertises
`spawns: 1`; older owners remain supported but cannot run spawn graphs. The template
returns its initial prompt reply and an execution-scoped handle. Application 28.9
adds Prompt spawned agent and Review spawned agent templates. Their explicit
execution-scoped inputs retain each handle across feedback rounds; two isolated
agents now complete a spawn-once review loop through these shipped templates.
Resume/restart templates now use ordinary SessionService lifecycle controls with
durable operation/launch attribution (application 28.14, runtime lifecycle-1).
Native-provider acceptance remains pending.
Application 28.25 adds the initial editable flow-node catalogue: Transform,
Format text, Condition, Merge and Join, using existing graph routing and worker
contracts. The IDE and authoring kit share source and a complete branching/join
example. Bounded feedback remains an explicit graph-edge policy.
Application 28.26 adds explicit copying from New huddle and CLI/MCP, preserving
bounded saved source/layout/docs/fixtures under a fresh random id with a stopped
placement. Reviewed source and capability checks precede publication; original
owners and private state are untouched.
Application 28.27 adds the initial creation starters: Manual flow and Two-agent
review, sharing editable node sources, layout/docs/input fixtures with the authoring
kit. The review starter requires explicit agent selection and uses existing bounded
feedback and provider dispatch; creation remains inactive.
The [usage guide](../../guides/huddle/README.md) describes the implemented slice.
Phase 4 now has runtime-owned interval, one-off date/time and daily/selected-weekday
calendar triggers, durable occurrence admission, coalesce/skip/bounded catch-up,
explicit timezone/DST semantics and capability gating. Calendar lookback is bounded
to 366 days. Filetree now observes bounded regular-file snapshots with worktree
bindings, globs, output exclusions, debounce and durable batches without a controller.
Git now observes worktree HEAD and shared repository refs with durable net-change
batches, common-directory deduplication and capability gating.
Migration 47 adds bounded, transactionally captured host session lifecycle/status
observations and typed retention gaps. Optional `sessionEvents: 1` now delivers these
observations into independent owners with durable source cursors, maintenance/reconnect
fencing and Session lifecycle editor settings. Runtime protocol 1.2 now supplies a
separate bounded native-turn stream for hook-based interactive and headless controls, retaining
exact outcomes and originating ask/huddle identities across controller disconnection.
Headless observations use exact command-correlated keys, successful native results
plus exit evidence, and immutable ask attribution. Interactive Codex now retains
exact native turn ids, including external turns and events preceding RPC replies,
with ordered in-process identity delivery. The Turn completed node is now available
in the editor with explicit worktree/live-agent settings. Automatic delivery feeds
completion nodes from durable source cursors, with bounded active polling,
maintenance fencing and reconnect catch-up. An internal completion subscription ledger pins exact targets,
validates contiguous durable native pages and atomically admits external completions
with their cursors. Optional `completionEvents: 1` now connects the ledger to private
owner lifecycle/delivery controls and captured script execution. Automated/unknown
completions are suppressed. Optional `completionPlans: 1` now supports read-only
retained/proposed activation plans and host capture of exact durable agent baselines
after queued review. Application 28.20 adds opt-in same-execution native confirmation through
`agent.askNative()` and a declared completion-trigger parameter. Native prompt/review
templates keep the same execution and feedback/turn/time budgets, require matching
ask and native evidence, and never emit an additional automated root. Real-provider
native feedback acceptance remains open.
Project-local HuddleTrigger adapters now run in bounded independent subscription
workers with atomic event/cursor admission, explicit resume policy and source-local
health. Their subscriptions survive frontend/controller disconnection, and the IDE
shows custom-source gaps. Application 28.17 adds a unified read-only trigger health
and accepted-backlog inspector in the IDE and CLI/MCP, including retained timer
coalescing/skipping and date disposition. Application 28.28 and runtime calendar-2
add monthly/yearly selection by month and day, skipping missing dates with a
bounded month search that handles non-leap centuries. Daily/weekday calendars
retain their existing contracts. Local readouts now execute
captured HuddleReadout adapters with durable intent, bounded receipts and explicit
unknown outcomes. Explicit owner/API observation and the history panel's Check
delivery action now reconcile uncertain deliveries through their captured adapters,
without resending or continuing ended graphs. Application 28.21 adds readout observation from cleanly stopped retained owners,
reusing captured adapters and the original ledger without restarting a graph.
Application 28.22 adds an editable Write report readout with explicit worktree,
relative path, text/JSON formatting and content-based delivery observation. It
creates complete files without overwriting conflicts; the authoring kit includes
the same source. Filetree output exclusions remain explicit.
Interrupted owners still require recovery first. Same-boot recovery on
macOS launchd lifetimes is implemented in application 28.24 using kernel resource
coalitions; detached host-session lifetimes retain reboot-only recovery. Explicit reboot recovery
now restores the recorded activation, queued work and trigger cursors in one
replacement owner (application 28.15, runtime recovery-1, migration 51). Running
scripts are interrupted and historical agent operations remain observation-only.
The IDE and CLI/MCP expose this action. Application 28.16 adds a per-run auto-start
switch and a paginated host-startup pass through the same recovery launcher. Only
armed, opted-in predecessors from an earlier boot are recovered. Native reboot
acceptance remains pending. Application 28.18 adds explicit same-boot recovery
for systemd/cgroup-v2 owners with retained containment and positive empty-scope
evidence. Application 28.19 adds bounded automatic recovery from existing owner-loss
reconciliation for armed supporting Linux runs, with Stop/archive/maintenance gates
and a retained three-replacement limit. Application 28.24 adds macOS launchd coalition fencing and verified native
crash/queued-work recovery on macOS 26.5.2 arm64. Detached host-session recovery and
broader native/platform acceptance remain pending.
See [implementation evidence](../../acceptance/huddle/README.md). Unshipped
API names and examples below remain proposals except where explicitly documented
in acceptance as implemented.

The user explicitly permits breaking puddlang changes during this work; its
current script API is not fixed. Prefer a coherent huddle execution model over
preserving an unused puddlang interface. Keep existing agent/terminal runtime
compatibility and document any changed puddlang commands/contracts.

A huddle is a third Puddle session kind alongside agents and terminals. It opens
a node-based IDE for building, inspecting and running an orchestration graph.
Triggers bring events into the graph, puddlang nodes do work, and readouts carry
results to other nodes or external services. Each live huddle has its own
independent runtime, so closing a view or replacing the daemon does not destroy
its orchestration state or subscriptions.

Read [HUMANS.md](../../../HUMANS.md) before UI work; it is the controlling design
brief. Read [SPEC.md](../../../SPEC.md), the [puddlang usage guide](../../guides/puddlang.md),
its [roadmap](../puddlang.md) and [acceptance checklist](../../acceptance/workspace/puddlang.md)
before changing execution. Some older roadmap sketches predate the implemented
puddlang slice; use current code and the usage guide for existing behaviour.

**Implementation agents must create and maintain `docs/acceptance/huddle/README.md`.**
Record what actually shipped, concrete contracts and storage decisions, migrations,
commands, tested versions, automated results, manual evidence and outstanding
limitations there after every phase. Keep this roadmap's phase status accurate.
Update SPEC, protocol documentation, CLAUDE and the rolling changelog when their
implemented surfaces change. Do not present a planned check as a passed check.
