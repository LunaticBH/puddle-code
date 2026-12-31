# Host lifecycle, updates and removal

[Back to huddle](../README.md)

## Implemented: application placements and runtime inventory

Application protocol **27.0** adds `Session.kind = 'huddle'` and its `huddle_id`.
This is a coordinated frontend/daemon major transition because older clients
validate a closed kind enum. Agent/terminal runtime protocol **1.1**, the huddle
owner's unshipped contract 1 and remote transport protocol 5 are unchanged.
Earlier foundation entries below describe their own increments, which added no
application wire changes.

Migration **43** adds a unique project/canonical-worktree/definition placement.
The internal `db/stores/huddle/placements.ts` opens one stopped identity, canonicalises
worktree aliases and returns the existing identity on repeated opens, including
an archived one. Different definitions in one worktree and the same portable
definition in different worktrees remain independent. Opening does not write
definition files, unarchive, arm triggers or launch an owner. The public authoring
service authorises the project/worktree and validates installed huddle support
before creating a placement; this helper grants neither scope nor runtime admission.

Database guards forbid provider/account/conversation attachment, branch ownership,
implicit cwd, conversion of an ordinary placement and relocation of a huddle's
identity. Huddle projections omit agent mode. Ordinary session creation retains
the agent/terminal-only request and UI types; ordinary resume, shell creation
and runtime inspection/restart refuse huddles before launch effects. A stopped
placement can use reversible archive/unarchive without registering onboarding.
Running huddle kill/archive now uses the controls described below; creation and
Start/Run routes are now implemented in application 28.2 as described above.

`RuntimeStore.prepare` records the huddle role, id and required capabilities in the
existing runtime inventory, checks that they match the placement and preserves
all ordinary launch fingerprints. Huddle bindings have no active terminal segment,
terminal-placement row or provider identity. Shared worktree/release retention
sees their prepared/running owners. Ordinary terminal observations cannot attach
segments to them. Migration retains historical agent/terminal records as role
`session`; it does not restart or rewrite their owners. Role-aware connections and
daemon projection and update checkpoints are implemented below; these internal
records do not enable public huddle launches.

The shared session glyph renders the Puddle mark and sidebar labels/search identify
the huddle kind. This is presentation groundwork; there is no creation tray action,
canvas, huddle tab or window content yet.

Verification: **269 tests in 39 files** passed across shared schemas, placement and
database migrations, ordinary runtime ownership, session runtime maintenance,
puddlang outcome migration and web session/glyph helpers. A separate real-store
session-boundary test passed, proving ordinary controls create no PTY/owner and
archive/unarchive adds no onboarding. Schema-42 migration coverage verifies
unchanged agent/terminal identities, fingerprints, cursors and terminal history,
including idempotent preparation with the old launch inputs. Older migration
fixtures now seed historical columns independently of the current session writer.
Shared/daemon/web TypeScript, scoped ESLint and changed-file formatting checks passed.

## Implemented: daemon adoption and lifecycle projection

`runtime/huddle/controller/` now owns discovery, coarse session projection and
retirement, composed by the ordinary runtime connection/reconciliation services
and wired into daemon startup/shutdown. Both roles share the existing exclusive
controller claim; `getHuddle` never exposes a graph owner through terminal controls.
Adoption validates the exact private launch, committed placement, build, huddle
scope and capabilities, without consulting the newly selected default runtime.

The unshipped owner contract 1 adds a persisted monotonic `observation` version,
`persistencePending`, `executing` and bounded `changed` notifications. Observation
versions are distinct from consumed command sequences. The owner publishes a
notification after persisting state; the daemon coalesces notifications and
inspects asynchronously. Settled idle owners have no polling timer. Failed
observations retry with bounded backoff; no mutation is retried. An armed owner
projects `running`, a stopped owner projects `exited`, and interrupted/failed
control projects `interrupted`. Detailed execution state and result history remain
in the private owner protocol/ledger; no public huddle projection endpoint exists.

`RuntimeStore.observeHuddle` checks scope, rejects pending persistence and backwards
versions, and commits the observation cursor with session status in one transaction.
A failed write preserves the prior cursor. Host maintenance pause/drain and daemon
shutdown include the huddle projector; release inspects changes accumulated while
paused. Disconnecting a daemon leaves independent graph workers running. The next
controller observes their results without sending Run or rearming triggers.

Retirement holds the existing launch, dispatch, execution and process-memory claims,
validates exact retained state, and writes the durable delayed-launch fence. Only
a clean exited state with stopped control, no active execution/workers and no
failure releases the binding and memory grant. A crash becomes `interrupted` while
retaining unresolved worktree, release and memory references; recovery still needs
descendant/service fencing. Corrupt, missing previously observed or mismatched
records remain unavailable. Boot reconciliation excludes huddles from ordinary
auto-resume and onboarding. This does not implement a new owner after a crash,
native service recovery or public Start at that increment; see the later 28.2 API
evidence above. Host-update checkpoint compatibility is
implemented in the later increment below.

Verification: the expanded shared/huddle and ordinary discovery, daemon adoption,
ownership, host-memory retirement, maintenance and compatibility suites passed
**334 tests in 50 files**. The subsequent **six-test huddle adoption suite** also
passed, adding real isolated daemon replacement: two daemon processes successively
adopt the same live owner, a script finishes across the handoff, and its effect
occurs once. Other cases cover mixed owner roles, controllerless completion,
pause/catch-up, no idle polls, failed projection rollback, forged/incomplete
observations, mismatched live metadata, clean shutdown and crash retention.
These fixtures use temporary homes, sanitized environments and deterministic
independent processes; they establish no native supervision or reboot promise.
Shared/daemon/web TypeScript, scoped ESLint and changed-file formatting checks passed.

## Implemented: pinned launch and exact-owner lifecycle controls

`RuntimeLauncher.launchHuddle` shares the ordinary launch admission, maintenance
pause, pending-attempt limit and independent supervisor. Its role-specific code
lives in `runtime/huddle/lifecycle/`. Only a capable installed runtime is accepted;
the ordinary explicit executable override does not silently imply huddle support.
The launcher captures the selected release, validates source/activation/bindings,
publishes an immutable revision, writes one launch intent, reserves host memory
and dispatches the common supervisor once. Authority and exact selection are
rechecked before intent/dispatch, including between systemd commands. Revoked
authority, changed selection, archived placement and unresolved prior ownership
refuse launch. An accepted or uncertain dispatch never falls back or redispatches.
Readiness requires authenticated adoption and committed projection. New owners
remain stopped until explicitly armed; launch alone executes no graph.

`runtime/huddle/controller/controls.ts` supplies queued Inspect, Apply, Arm, Run,
Interrupt and Stop. Each queued operation retains its original owner/client and
rechecks authority before dispatch; it cannot target a later owner. Commands wait
for durable projection where relevant, while unknown outcomes stay explicit.
Apply expects its revision already published by the authorised source service.
Run carries a stable caller event id and observes duplicate acceptance rather
than creating another execution. Resource bindings remain supplied by a trusted
caller; public project/account/worktree resolution is not enabled by these helpers.

Migration **44** adds `huddle_stop_requests`, without a terminal segment. Stop is
consumed durably before shutdown, so a repeated request only observes the exact
owner's outcome. Kill and Archive on existing huddle sessions use this path; Archive
waits for verified clean shutdown and refuses unresolved crashed ownership. It
keeps definition/worktree files and session history. These controls share ordinary
maintenance pause/drain. Changing the selected default to an unsupported runtime
does not block Stop on an existing capable owner.

A launch which has neither retained state nor a consumption marker can retire
under all launch/dispatch/execution/memory claims and a durable delayed-start fence.
This permits a new explicit attempt after pre-dispatch memory refusal. Missing state
after consumption does not prove that scripts never started. Automatic service
cleanup now excludes interrupted huddles; their memory/worktree/release references
remain protected until descendant recovery is proven.

Lifecycle verification uses a temporary installed layout containing the bundled
owner/helpers and a copied Node executable, with a deterministic supervisor runner.
It covers inactive launch, pinned selection, a lost supervisor reply, stable Run
deduplication, interruption, lost Stop acknowledgement, consumed Stop, authority
revocation while queued, unsupported/default changes, invalid activation and memory
refusal. A real isolated daemon HTTP Archive request stops a busy huddle before
archiving its placement. This establishes backend integration, not native manager
or reboot acceptance. Historical migration fixtures now build actual schema-36/38/39/40
databases from the ordered migrations instead of relabelling current tables.

Verification: the expanded shared/huddle, runtime controller/lifecycle, host-memory,
maintenance, database and puddlang outcome run covered **492 tests in 74 files**.
It passed 488 tests and exposed four historical-fixture failures; after the fixture
corrections, all **34 tests in those four files** passed. Shared/daemon/web
TypeScript, scoped ESLint and changed-file formatting checks passed. Native service
manager and reboot acceptance remain unperformed.

## Implemented: host-update compatibility, checkpoints and adoption

Archives now include a separate `DAEMON_RUNTIME_CAPABILITIES.json`, generated by
`puddled --daemon-runtime-capabilities`. Format 1 binds the daemon build and
application protocol to supported huddle owner/definition/component/ledger
contracts. Runtime execution support in `RUNTIME_CAPABILITIES.json` does not imply
daemon adoption support. Historical `HOST_CAPABILITIES.json` remains unchanged;
ordinary owners need neither new declaration. Readers inspect at most 32 KiB,
reject symlinks/non-files/malformed metadata, and validate the exact staged
receipt, generation, version and application protocol without executing candidates.
A missing declaration supplies no huddle support.

Daemon-update preflight inspects huddles through their own authenticated clients,
requiring matching launch/scope/capabilities, durable progress and service lifetime.
It checks explicit candidate support, fingerprints role/id/contracts with ownership,
and binds daemon role metadata into approval. It rejects unresolved interrupted
huddle inventory; runtime-default updates still leave existing owners alone.
Shutdown checkpoints retain optional `huddle: {id, capabilities}` beside each
huddle owner's existing identity, pinned build/release and committed observation
cursor. Ordinary checkpoint entries keep their existing shape. The existing raw
checkpoint digest includes this metadata.

Activation, stopped-update continuation and explicit restart recovery all require
candidate huddle support before selection/start. Recovery reads current committed
SQLite/WAL and the huddle's own launch/state format without migrating it; owners
created after the original checkpoint require support too. It retains the exact
huddle identity/contracts across subsequent recovery attempts and rejects lost
or incomplete committed progress. Fresh adoption checks the same live huddle,
matching scope/build/contracts and settled durable projection under a newer daemon
controller. A terminal journal or changed runtime default cannot stand in for that
proof. Neither inspection nor adoption sends Run, rearms a graph or replays a
completed invocation.

Verification includes real independent ordinary and huddle owners in temporary
homes: mixed shutdown checkpoint capture, read-only recovery, absent/incompatible
candidate support, changed huddle identity/contracts, incomplete persistence and
controller replacement while a script completes. Fresh adoption observes one
completion with one side effect. Candidate metadata tests cover old releases,
version/protocol mismatch, bounds, symlinks, non-files and changed stage receipts.
These fixtures simulate service lifetime and use metadata-only candidate paths;
they establish neither native supervision nor packaged upgrade/reboot acceptance.
Public creation/Start and fenced recovery of a crashed huddle remain unfinished;
removal/collection and stopped-host startup integration follow below.

The expanded shared, host-update and huddle-controller regression run passed
**488 tests in 66 files**, with **4 tests in 2 files skipped** by their existing
historical-upgrade/native-supervisor gates. Shared/daemon/web TypeScript, scoped
ESLint and formatting checks passed. The compiled daemon's passive role inspection
also returned the declared contracts with an empty isolated home remaining empty.
No host archive was built or native service started for this increment.

## Implemented: host removal, purge fencing and release references

The offline removal controller adopts huddles through their own connection and
projector beside ordinary runtimes. Internal review/inspection code lives under
`host/removal/runtimes/`. A huddle review binds its immutable placement, release,
contract requirements, current activation/control generation, executing/live-worker
state and failure. It targets the entire owner and work admitted under that
activation. Retain sends no lifecycle command. Stop re-inspects inside the existing
huddle control queue, rechecks participating authority and consumes durable Stop
only after the review still matches. A changed activation/impact or unresolved Stop
refuses dispatch; no command moves to a replacement owner. The existing public
removal reply remains unchanged: a huddle is an owner with zero terminal PTYs.
A richer huddle-specific review presentation remains part of product UI integration.

Shared exact-binding and retained-state validation now lives under
`runtime/huddle/ownership/`, used directly by adoption, update recovery, removal
and collection. Purge fencing requires a clean exited huddle (or positively
never-consumed launch) before unregistering its runtime service. Missing previously
observed state, pending persistence, mismatched identities/contracts and live or
unresolved workers cannot prove retirement. The existing ownership claims and
permanent launch fence still exclude running or delayed owners. Purge continues
to require the separate later-boot barrier and worktree review before data deletion.

Release collection retains all live and unresolved huddle bindings and their pinned
software. Clean exit alone does not retire executable references: the unchanged
launch/consumption/final-state/service evidence must span the existing later-boot
barrier. Collection fingerprints the huddle evidence as well as the binding,
assets and supervisor, and charges reads to the common bounded inventory budget.
Changed final-state evidence restores the release pin. Executable reference
retirement preserves source definitions, revisions, execution ledger and session
history. Ordinary-owner fingerprints and public protocol shapes remain unchanged.

Verification uses independent huddle/ordinary processes in temporary homes. It
covers offline Retain/Stop, changed activation inside the Stop queue, revoked
authority before Stop intent, consumed Stop without redispatch, purge refusal for
unresolved workers, ownership exclusion and retained release pins until a simulated
later boot. Definition files and `huddle.sqlite` survive runtime disposition and
reference retirement. Metadata-only release files and simulated boot UUIDs are
not native manager, installed-release deletion or reboot acceptance.

The focused lifecycle/removal run passed **39 tests in 7 files**. The expanded
removal, collection, huddle-controller/lifecycle and memory-retirement run passed
**227 tests**, skipped **1** existing gated test, and found two process tests using
a stale protocol-26 CLI bundle. Rebuilding the local CLI and rerunning those two
tests passed **2/2**. Shared/daemon/web TypeScript, scoped ESLint and formatting
checks passed. No production daemon or native supervisor was started.

## Implemented: selected-daemon startup compatibility

`host/startup/huddles.ts` checks committed huddle requirements before the selected
service is started. It opens an existing owned application database read-only,
observes committed WAL state without migrations, and bounds inspection to 4,096
huddle bindings with at most 1 KiB of contract metadata per binding. Unknown newer
schemas, malformed/oversized contracts, missing adoption support, mismatched
selected VERSION/metadata and an insufficient database schema ceiling refuse
startup. The shared passive reader validates the selected daemon's version and
application protocol with `DAEMON_RUNTIME_CAPABILITIES.json`, just as staged
update inspection does.

The check runs within the existing controller/update/installer claims, before
idle-launchd unload or systemd rate-limit reset and again after asynchronous
supervisor work before releasing the controller for startup. It does not alter
selectors, control epochs, application rows, owner state or launch intent. Fresh
homes and historical schemas without huddles retain their previous startup path;
ordinary-only databases require no huddle capability metadata. Existing owners do
not acquire a dependency on the currently selected default runtime's huddle support.

This is compatibility admission, not proof that any huddle has recovered. A
compatible daemon can start with interrupted huddle bindings so users can inspect
and recover them; the check does not replay, rearm or restart their work. Retained
huddle references require support even when their owner is no longer running.
Explicit reboot recovery and auto-start are implemented above; native service supervision remains
separate acceptance gates.

Verification uses live isolated ordinary/huddle owners with scripted systemd
commands. It verifies no replay or database/launch changes, rejection before
service mutation for missing/unknown contracts or schema/version mismatch,
reinspection after rate-limit reset, and successful controller startup admission
with an interrupted huddle still marked interrupted. The synthetic service start
does not establish native manager or reboot acceptance.

The expanded startup, restoration, candidate-reader and huddle-update regression
run passed **92 tests in 9 files**. Shared/daemon/web TypeScript, scoped ESLint and
changed-file formatting checks passed. No production daemon or service manager
was started.
