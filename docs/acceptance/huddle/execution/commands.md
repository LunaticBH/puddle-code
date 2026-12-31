# Agent dispatch, mailbox and execution controls

[Back to huddle](../README.md)

## Implemented: automatic agent dispatch and declared session bindings

`huddle/operations/dispatch/` now drives the owner mailbox from the production
daemon composition. It shares the same `RuntimeProgrammeTurns` instance and
busy gate as ordinary puddlang.
Authenticated owner operations must match the immutable runtime identity and a
captured script component declaring session/worktree resources. The host rechecks
profile, target incarnation, placement, worktree and Stop/archive constraints at
dispatch. Scripts receive no host credential.

Start/Apply admit local script components with `sessions` capability and explicit
`worktree` and `session` resource parameters. Session values are Puddle placement
UUIDs, supplied literally or through variables. The selected agent must already
have a supported live runtime in the same project and declared canonical worktree.
Activation captures its exact runtime/incarnation; later admission rechecks reject
changed bindings. Busy agents can be selected but refuse concurrent asks. Other
account/project/provider selectors and spawn/resume/stop operations remain
unfinished. Agents in distinct registered worktrees can be selected by distinct
nodes; one node's session resources must share its declared worktree.

Runtime capability **`operations: 2`** adds `operation-unavailable` and retained
`{ rejected: string }` outcomes for positively unsent asks. Unknown sends remain
unknown while the waiting node fails; they never become retry permission. New
controllers can still adopt capability-1 owners and owners without operations;
automatic dispatch and agent-capable Start/Apply require capability 2. Existing
local-only graphs remain usable on older huddle owners. Application 28.2, ordinary
runtime 1.1 and owner/ledger format 1 remain unchanged.

Database migration **46** adds `cancellation_attempted` to the immutable huddle
turn mapping. Cancellation checks the original placement/segment and consumes
this intent immediately before one `cancel-turn` send. Replacement dispatchers
cannot repeat an uncertain cancellation or target a replacement agent. User
interruption and root deadlines cancel admitted turns; daemon shutdown or
maintenance suspension preserves them for later observation. The dispatcher
participates in maintenance pause/drain before runtime connections and projection
pause, and drains before SQLite closes.

Owner invalidations schedule bounded scans (four concurrent scans, four pages per
pass). At most 64 operation tasks are retained across the daemon. Pending admitted
turns observe committed results at 250 ms intervals; settled/idle graphs do not
poll. Daemon/controller replacement reads consumed operations and retained agent
results, saves exact outcomes in the live owner, then acknowledges host retention.
It never resumes a script stack or resends an accepted prompt. Unknown claims
without host admission remain unresolved until owner failure/deadline handling;
no absence inference permits another send.

An outcome exceeding the huddle JSON envelope fails the waiting node, retains the
unknown operation and leaves the full host result unacknowledged. Explicit
retained-result disposition remains unfinished. Host-side reconstruction after a
huddle owner crash, packaged/SSH/reboot continuity and real-provider acceptance
remain separate gates. Shipped agent-node templates, spawn/resume and external
triggers/readouts are still required by the roadmap.

Verification: **462 tests in 67 files** passed across all shared tests and the
huddle, puddlang, startup, update-checkpoint/maintenance, migration and ordinary
programme-turn suites. After tightening lost-settlement handling and adding
schema-45 migration coverage, **18 focused tests in two files** passed. The new
process checks cover automatic completion, busy refusal, maintenance admission,
exact interruption, dispatcher handoff, replacement controller/reconciler
connections and observation after a lost settlement reply. These use isolated real
owners with a test provider, not production accounts or native windows.
Shared/daemon/CLI TypeScript builds, repository ESLint, Prettier and colour-token
checks passed.

## Implemented: private owner agent-operation mailbox

`runtime/huddle/operations/` connects captured script workers to an owner-local,
durable ask queue. Attach resolves only explicitly declared session resources in
the node's declared absolute worktree; an arbitrary worker handle cannot select
another agent. Resolved activation references retain the exact target runtime,
incarnation, placement, project and canonical worktree as bounded, inspectable
`huddle-agent:` JSON strings. These strings grant no host authority. The shared
puddlang attach field now permits up to 4,096 characters for these references;
ordinary puddlang attach resolution is unchanged.

The original optional **`operations: 1`** huddle capability introduced private
`operation-page`, `operation-claim` and `operation-settle` commands. Existing
owners without it remain adoptable and retain their original handshake metadata;
they refuse mailbox commands. Candidate daemons lacking the capability cannot
adopt owners that require it. Application 28.2, ordinary runtime 1.1, private owner
contract 1 and ledger format 1 remain unchanged; the dispatcher above requires
database schema 46 and operation capability 2.

Ask intent enters the ledger before the controller can claim it. A claim consumes
the operation and root turn budget before any external send. Repeated claims only
observe; a lost reply never permits redispatch, even when no agent turn was sent.
The worker waits across controller disconnect within its existing deadline and
cancellation policy. Unclaimed cancellation is positively unsent; cancellation
after consumption preserves an unknown outcome. Owner crash still interrupts
arbitrary TypeScript rather than reconstructing its stack.

Settlement binds the exact retained operation scope and stores the complete agent
outcome and host receipt before replying to the worker or controller. Repeated
equal settlement observes the saved result; conflicting scope, outcome or receipt
is refused. Late results can settle an interrupted operation without restarting
the graph or emitting its outputs. Only confirmed durable settlement permits the
host adapter to acknowledge and reclaim the corresponding agent result.

Pages contain at most 16 records and 1 MiB of JSON, with ordered unique ordinals.
Cursors enumerate rows; refresh earlier pages to observe outcome changes. Pending
asks reserve shared owner memory within a 16 MiB/64-request local allowance before
recording intent. Agent outcomes must fit the existing 256 KiB huddle JSON value
limit, including JSON escaping and receipt overhead. A reply fitting the agent's
raw-text limit may exceed this envelope; it is rejected without truncation or host
acknowledgement. The dispatcher fails the waiting node and retains this result;
explicit disposition remains unfinished.

Tests drive a private controller explicitly against real isolated huddle/script
and test-provider agent processes. They cover durable settlement before host
acknowledgement, controller reconnect, consumed claims after a lost reply,
conflicting/late settlement and legacy capability adoption. Unit checks cover
binding scope, memory refusal, cancellation, single-spend root budgets and bounded
wire contracts. This is not native-provider or production application acceptance.
The automatic dispatcher and resource admission are described above. Spawn/resume
operations and shipped agent nodes remain pending.

Verification for this increment: 340 automated tests across 50 files passed
(shared huddle/installation, daemon huddle/puddlang/startup/checkpoints and ordinary
programme turns). Shared, daemon and CLI TypeScript builds, repository ESLint and
Prettier checks passed. Native-provider and packaged continuity acceptance remain
outstanding.

## Implemented: host-side exact agent-turn admission

`huddle/operations/turns/` now supplies a host-side ask/observe/acknowledge adapter
for huddle callers. It is an internal building block: the private huddle-owner
transport and production composition are implemented above. Shipped spawn/attach/
resume nodes remain pending; custom scripts can attach to declared sessions.

Migration **45** adds `huddle_runtime_turns`, independently of daemon-owned
`puddlang_runs`. An immutable admission binds the source owner identity,
execution/invocation/operation, revision/activation, exact destination runtime,
incarnation, placement/project/worktree and a canonical request digest. The row
retains the admitted agent turn, segment and native reference, plus an eventual
result receipt. Identity strings alone grant no authority: the private bridge
must supply a current dispatch/observation authority callback after validating
its owner, retained invocation, operation and declared resource bindings.
Database checks additionally enforce matching profiles, immutable source identity,
explicit worktree/placement, live dispatch targets and Stop/archive exclusion.
Observation and cancellation of an already admitted turn remain distinct from
permission to send another prompt.

`RuntimeProgrammeTurns.askFor` shares the existing busy gate, inspection,
one-send transport, correlated rejection handling and exact cancellation path
with ordinary puddlang asks. `db/stores/runtime-results/admission.ts` allocates
ordered identities across both caller tables and retained watermarks, and reserves
existing host/runtime result capacity in the same transaction as caller admission.
Failed mapping writes roll back the reservation. A positively unsent/rejected
request releases unused result capacity while retaining its non-reusable operation
identity; uncertain dispatch retains its debt. No ordinary agent IPC or protocol
version changes are required.

Huddle reads **do not mark replies consumed**. The host retains completed, failed
and cancelled outcomes until the private owner bridge confirms it durably stored
the exact result in the huddle ledger. An exact receipt then atomically records
acknowledgement and makes the agent result reclaimable. Repeated acknowledgement
is observation-only, even after result reclamation; a changed receipt/request or
binding is refused. Reconnection observes the admitted turn and never calls ask
again for that operation. Binding retention is bounded at 1,000 per execution,
16,384 per source owner and 65,536 per host; reaching a limit refuses new admission
without deleting replay protection. Safe operation-aware collection remains
unfinished, alongside the broader host resource accounting work.

Verification uses a synthetic source-huddle binding/authority and real isolated
agent owners with a test adapter. It covers a lost start-turn acknowledgement,
a replacement controller adopting the still-running agent's result without replay,
shared huddle/programme busy admission, revocation after inspection, positive
rejection cleanup and cancellation of the exact admitted turn after huddle Stop.
Database tests cover mixed-caller ordering, scope/worktree changes, request JSON
round trips, capacity rollback, retention bounds, unread results through pressure
and a separately reopened database, receipt/reclamation semantics and schema-44
migration preserving existing programme mappings/results. The older terminal
migration fixture now constructs an actual schema-31 database rather than
rewinding today's schema number while leaving newer tables behind.

Verified 2026-11-08: the expanded shared/huddle/puddlang, programme-turn,
runtime-lifecycle, database and startup run passed **536 tests in 80 files**;
three opt-in native/staged-runtime tests were skipped. The focused turn suites
then passed **26 tests in three files**, including the added controller-replacement
and canonical-request checks. After extracting scope checks into `authority.ts`,
all ten turn-store checks passed again. Shared/daemon/CLI TypeScript, repository
ESLint and Prettier passed. No production daemon, provider account or native
window was used.

This does not establish provider-native or full huddle graph integration, actual
huddle-owner receipt delivery, packaged daemon replacement, SSH or reboot survival.
The mailbox and automatic dispatcher increments above add owner intent, exact
settlement and consumed-operation observation; their evidence is separate from
these original host-adapter tests.

## Implemented: IDE execution controls and live history

`web/features/huddle/execution/` groups transport, shared command/query state,
input review and history presentation. Application 28.2, local/SSH transport and
the existing native huddle capability gate execution controls. Older supporting
hosts retain authoring without calls to these newer routes. No protocol or database
version changes were needed for this UI increment.

- Start and Apply inspect the owner and freshly capture saved source before
  showing its digest, definition worktree and editable JSON variables. Declared
  defaults are visible; missing required or invalid values fail before dispatch.
  Dirty local buffers under the definition directory and source conflicts block
  source activation. Start alone sends no manual event.
- Run uses the reviewed activation and a fresh per-dialog event UUID. Input is
  explicit bounded JSON, initially `null`. Saved manual-trigger nodes are only
  suggestions; an existing active trigger id can be entered when the revisions
  differ. Run never saves or applies source edits.
- Interrupt, Resume of the retained activation, and Stop use inspected owner
  targets. Runtime status distinguishes stopped, armed/idle, executing,
  interrupted and unavailable observations, and identifies host-session lifetime.
- Pending/error state is shared per placement in one renderer and survives view
  remounts. Mutations have no retry/reconnect queue. Any failed command requires
  explicit runtime/history observation before a subsequent command; failed
  observation retains that barrier. Separate native windows still rely on the
  server's exact-owner admission and event identity.
- Run acceptance opens live history at the returned execution id; it does not
  imply completion. History offers bounded execution pages and per-execution
  node/operation pages, showing states, inputs, results and consumed dispatch.
  Previous/Next and refresh retain cursor semantics; focused runtime and visible
  history pages poll every three seconds, stopping on errors. Value previews are
  visibly truncated at 16 KiB. Full-value export remains unfinished. The later 28.10/28.12 increments above
  add connected-owner revision/binding inspection and stopped-owner history.

UI-only verification uses `test/huddle/execution.browser.mjs`, with synthetic
HTTP replies and no daemon or provider. It covers the 28.1 capability gate,
required variable validation, held Start without duplicate dispatch, explicit
Run/results, dirty source, saved Apply, Interrupt/Resume/Stop, stale source after
review, accepted Run with a lost reply, failed outcome observation, explicit next
input, pagination and narrow dialogs. Existing authoring/editing regressions cover
creation/opening, unsupported runtimes, shared drafts, conflict review and closing
views without execution. These checks establish UI behaviour only; real isolated
owner/API evidence is recorded separately below. Native service, live-provider,
SSH and reboot acceptance remain pending.

Verified 2026-11-08: all three huddle browser scripts passed against the UI-only
preview; seven huddle unit tests in three files passed. Shared/web TypeScript,
repository ESLint, Prettier and semantic-token/contrast checks passed. Reviewed
light-theme history and dark-theme narrow input screenshots. The `pnpm lint`
wrapper tried dependency installation and stopped before running checks; the
installed ESLint, Prettier and token-check commands were run directly instead,
without changing dependencies. No production daemon or native window was started.

## Implemented: local/SSH lifecycle admission and live history API

Application **28.2** adds the following placement-scoped routes under
`/api/huddle/:profile/sessions/:sid`. Source creation/opening and saving remain
inactive. These routes use the existing local/SSH lease and host-origin boundary;
remote profile leases and connector requests remain excluded.

| Route | Behaviour |
| --- | --- |
| GET `runtime` | Inspect the connected owner's target, build, lifetime, lifecycle and execution state. A disconnected owner exposes identity/build only. No owner plus unresolved ownership is distinct from a clean stopped placement. |
| POST `start` | Require an inspected saved-source digest and explicit variable bindings. Capture and validate source under the registered repository lock, admit one pinned owner, then arm it. No manual event is sent. |
| POST `apply` | Require the same source inputs plus the reviewed owner/activation target. Publish captured source, then activate it against that target. Previously accepted executions retain their original revision/bindings. |
| POST `rearm` | Arm the reviewed retained activation; do not capture changed source or replay interrupted inputs. |
| POST `run` | Require the reviewed target, manual-trigger node, caller-generated UUID event id and explicit JSON data. Return execution acceptance/duplicate status separately from completion. |
| POST `interrupt` | Interrupt the reviewed owner, retaining its history. |
| POST `stop` | Review the exact owner/activation, consume durable Stop once and observe clean shutdown before reporting success. |
| POST `history` | Read one bounded page from an explicitly selected live runtime/incarnation. Execution pages may filter by revision; invocation/operation pages require an execution id. |

`huddle/execution/` owns placement authority, source admission, registered-worktree
binding and public projections. It shares `HuddleService.withSnapshot` rather than
duplicating source capture or repository locking. Every asynchronous admission and
private dispatch rechecks the profile, project, placement and request authority.
Start and Apply reject archived placements/projects, stale captured source,
invalid variables and unsupported execution modes. Concurrent Starts share the
repository lock and cannot replace a newly admitted owner. A lost launch/arm reply
leaves the actual owner observable; it never causes another launch. A later
explicit Start after clean Stop creates a new runtime.

This slice runs queued manual inputs, local script nodes and built-in result
readouts. Explicit literal/variable worktree settings resolve to canonical roots
registered to the definition's project. Supporting owners now also admit declared
session resources and attach/ask scripts. Account/project/provider selectors remain
rejected; custom trigger subscriptions and readouts are covered above. Cross-project binding remains
unfinished. Scripts retain the trusted-code execution model; these checks are not
an OS sandbox.

Installation event identity is a private `{ format: 1, id: UUID }` record in
`huddle-host.json`, created once under a host claim with durable publication. It
is not a credential. Corrupt/symlinked records are refused rather than replaced.
Ordinary runtime 1.1, private huddle contracts and database schema are unchanged.
Changing the selected default to an unsupported runtime blocks new Start, but does
not replace or disable an existing capable owner. Missing/symlinked source blocks
new work; inspection, history, Interrupt and Stop do not require source files.

History projections omit private ledger keys/limits, invocation activation tokens,
operation input/target data and all owner secrets, launch paths and process data.
Node inputs/results remain visible as workflow data. Bound pages retain the
existing 256-row/1 MiB private-ledger limits. Their cursor enumerates rows, not
changes: refresh earlier pages for mutable outcomes. Public inspection identifies
the active activation; application 28.10 now exposes its revision digest, source
and binding details through the review endpoints documented above.
Retained history after owner shutdown is now implemented in 28.12 above.
Explicit reboot recovery, auto-start controls and resume/restart nodes are implemented above; full native/provider lifecycle acceptance remains unfinished.

Verification: **377 tests in 53 files** passed across the shared schemas, complete
huddle suite, daemon profile-authority tests and connector policy tests. Six new
API tests use in-process Hono routes with real isolated owner/worker processes,
an installed-release fixture and a fake supervisor. They cover saved Start without
input, exact Run deduplication and result observation, Apply to changed script
bytes, stale targets, Interrupt/Rearm/Stop, concurrent Starts, lost arming/Run
replies, later explicit Start, unsupported defaults, missing source, wrong/remote
profiles, revoked authority and changed worktree bindings after storage admission.
Additional tests cover public projections, bounded requests, empty-graph variable
validation, unsupported adapters and persistent host identity. Shared, daemon, web,
CLI and desktop TypeScript builds, scoped ESLint and formatting passed. This is
isolated API/runtime evidence, not IDE interaction, native service supervision,
live-provider, SSH or reboot acceptance. No production daemon was launched.

## Implemented: reviewed-owner commands and bounded history reads

The internal daemon controller now requires an inspected runtime id, incarnation,
control generation and activation id for Apply, Arm, Run and Interrupt. Activation
identity binds both the captured revision and its resolved settings. The controller
pins the owner before queueing, inspects and compares the activation inside the
queue, then rechecks authority and consumed Stop immediately before dispatch.
A queued Run cannot silently follow an earlier Apply to another activation.
Request values are copied before queueing; callers cannot replace reviewed input
by mutating their objects. Existing session kill/archive and reviewed host removal
retain their exact-owner Stop policy and durable consumption.

`HuddleRuntimeControls.records` reads executions, invocations and operations from
one explicitly selected live owner, with query/record validation in
`runtime/huddle/controller/history.ts`. Invocation/operation queries require an
execution id; execution queries may filter by revision. Pages retain the ledger's
256-row/1 MiB bounds and validate row ordering, identities, schemas and parent
filters. Responses are discarded after authority loss or owner replacement.
These are retained-row cursors, not a stream of updates: refresh a previous page
to observe its mutable outcomes. An empty page retains the requested cursor.
Unknown operations remain unknown.

This controller increment originally added no HTTP routes or UI controls; the
28.2 routes above now reuse it. It does not read stopped owners' ledgers or change
private owner contracts, ordinary runtime 1.1, or remote protocol 5. The separate 28.12 path above now projects retained history without an owner;
the IDE uses both routes according to the selected history source.

Verification: **184 tests in 31 files** passed across shared/huddle and
daemon/huddle, including five new real isolated-owner controller tests and four
history validation tests. They cover stale owner/incarnation/activation/generation,
Apply before queued Run, observable results and mutable-page refresh, lost Run
acknowledgement without redispatch, authority loss, Stop during inspection, and
copied queued activation inputs. The existing pinned-launch, archive/removal,
daemon replacement and host-update tests passed. Shared/daemon TypeScript and
scoped ESLint passed. The first restricted run could not create temporary sockets;
the successful run used isolated test processes with socket permission. No
production daemon or native desktop was launched.
