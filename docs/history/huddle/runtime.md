# §§7–8 · runtime, recovery and compatibility

[Back to huddle](README.md)

## 7. Independent huddle runtime and recovery

Implement a huddle role in the installed runtime distribution, reusing independent
service launch, permanent claims, process identity, bounded transport, memory
admission and pinned release handling. Each live huddle gets one owner, independent
of puddled and independent of the managed agents it controls. Node and extension
workers are children of that huddle owner; agent runtimes keep their existing
ownership and lifecycle. Do not nest agents under a service that kills them when
the huddle exits, or copy the agent owner wholesale into a second implementation.

The huddle owner holds the active revision, scheduler, trigger subscriptions,
durable inbox/outbox, execution budgets, node workers and operation ledger. Puddled
provides authorised control, application-state projection, account/worktree
resolution and dispatch into existing session services. Use a private,
profile-scoped huddle control identity bound to its owner/incarnation; a browser
lease, lifecycle nonce or raw environment id must not become persistent authority.
Revalidate scope and exact targets after asynchronous work and at dispatch.

This requires a new host operation bridge. The host-side exact-turn adapter is
now implemented under `huddle/operations/turns/`, sharing the ordinary dispatcher
with separate durable huddle identities and result receipts. Private owner
transport and script attach/ask queueing now live under `runtime/huddle/operations/`;
production dispatch and exact session-resource admission now compose these
through `huddle/operations/dispatch/`. The owner spawn outbox and execution-owned
handles now live under `runtime/huddle/operations/spawns/`; separate private spawn
messages are composed by the owner behind optional `spawns: 1`, now advertised. Automatic
spawn dispatch now shares the daemon operation queue and maintenance gate. Start/Apply
resolve explicit account ids, matching scripted-turn providers, the source project
and canonical registered worktrees, with admission rechecks and owner capability
gates. Owned-agent cleanup now has separate retained intent/acknowledgements and
shares the operation dispatcher. Resume/restart now use a third lifecycle lane,
calling existing SessionService controls and retaining exact replacement identity
with migration 50; they do not acquire spawn cleanup ownership. Ordinary
puddlang runner operations still depend on a daemon-owned run record. Extract/reuse their agent
semantics with an explicit owner caller type and durable invocation keys. During
daemon absence, owner-local triggers and scripts can continue; operations needing
daemon account/session/worktree control wait within declared limits. Reconnection
observes accepted operations before any new dispatch. Do not give huddle workers
the host master credential or silently start a daemon from an agent environment.

### What survives which restart

| Event | Required outcome |
| --- | --- |
| Frontend close/reload or SSH viewer disconnect | Owner, workers, schedules and watches continue under their admitted host lifetime. Reopening observes the same identities. |
| Daemon replacement | Owner and node workers remain alive; local triggers keep recording events. Accepted agent turns continue in their owners. Daemon-dependent operations wait; the new daemon adopts retained events and outcomes without redispatch. |
| Huddle worker failure | The owner records interruption/failure for that invocation. Other nodes/subscriptions follow the declared failure policy. Unknown external effects are reconciled, never assumed absent. |
| Huddle owner crash | A single replacement, after positive old-owner/child fencing, restores subscriptions and durable queues. Completed nodes are not rerun. In-flight arbitrary TypeScript is interrupted; reconcile its recorded operations and expose unresolved work. |
| Machine reboot | Re-establish owners according to an explicit huddle auto-start setting and the last armed/stopped intent. Restore cursors and pending durable events; apply missed-event policy. Lost script/process memory cannot be reconstructed. |
| Limited SSH/host-session supervision | Report the same limited lifetime as ordinary runtimes. Either refuse an always-on huddle requirement or expose the limitation explicitly; process-group separation alone does not establish logout survival. |

**Surviving daemon replacement is not durable continuation of arbitrary
JavaScript after an owner crash.** The graph and trigger service recover from
durable records; an in-flight script body cannot be resumed at its previous
`await`. Checkpointable built-in nodes may recover through named, versioned state
transitions. Arbitrary nodes require explicit user-directed recovery or a declared
safe retry policy after their external effects are reconciled. Keep this visible
in both node documentation and the run inspector.

Recovery prerequisite now implemented: ask/spawn intent commits an immutable
`operation-origins` record with its exact caller identity in the same ledger
transaction. Mailbox observation, settlement and spawn cleanup preserve that
origin across reconstruction; they do not relabel old work as a new incarnation.
Explicit reboot recovery now uses verified boot change and retirement claims to
fence descendants, one atomic predecessor/successor mapping, a copied ledger and
restored subscriptions/queues. Old operations retain observation-only host authority.
Explicit per-run auto-start is implemented in 28.16. Application 28.18 adds
explicit same-boot recovery with retained Linux systemd/cgroup-v2 containment;
bounded automatic Linux recovery follows in 28.19. Application 28.24 adds macOS
launchd resource-coalition fencing through the same recovery path, including normal
service retirement before kernel reaping. Native crash/queued-work acceptance passes
on macOS 26.5.2 arm64. Detached host-session recovery and broader platform acceptance
remain open; missing native proof never permits a PID-based substitute.
Legacy rows without provenance must retain their verified original launch identity;
never backfill them from a replacement's identity.

Before each prompt, spawn, restart, file write or readout delivery, persist intent
and an operation id. Retain exact resource identity, attempt state and outcome.
Lost replies do not reset dispatch consumption. Record a node's completion and
outgoing events together so a crash cannot lose an edge or deliver it twice as
two distinct invocations. Durable inbox deduplication is local to the huddle;
external systems need their own idempotency/reconciliation support.

Triggers must work without a renderer. Host time and filesystem/Git observation
belong to the owner or its supervised adapters. Reuse bounded watcher techniques,
with no per-tab timers or Git subprocesses. Puddle lifecycle/turn subscriptions
need a retained source stream with cursors, scoped reads and gap reporting; the
current public WS feed is not sufficient. Retain events at their authoritative
agent/runtime source through daemon absence, and acknowledge only after durable
huddle admission. If a retention limit prevents continuity, show a blocked/gap
state instead of silently dropping or fabricating a turn-completed event.

Bound subscription count, disk/memory, queue length, output size and retry cadence.
Storage exhaustion stops new admission before unrecorded external work starts;
it must not silently discard accepted events or terminate unrelated agent PTYs.
Trigger health and backlog remain inspectable, including missed/coalesced events.
Share host resource admission and reference-aware release/artefact collection;
retained old graph revisions and workers pin their dependencies until safe to retire.

## 8. Compatibility, authority and rollout

Keep existing agent and terminal runtime contracts backward compatible. A newer
daemon must continue adopting supported older owners; installing huddle support
must not restart or convert them. Feature support comes from the exact selected
runtime's passive metadata and confirmed live handshake, not its release name or
the mere presence of `puddler`. Advertise huddle role, graph/contract support and
required retained-state compatibility using explicit bounded capabilities.

Gate **creation and start** in both frontend and daemon on runtime and daemon
support. Missing metadata means unsupported. A newer frontend can still inspect
plain definition files on an unsupported host, with an upgrade explanation; it
cannot create a huddle placement, dispatch a new role to an old executable, or
fall back to a daemon-owned runner. Recheck the pinned runtime selection before
launch intent. Existing huddles remain attached to their capable pinned owners
when the default runtime changes; unsupported defaults block new launches only.

Adding `huddle` to the current closed session-kind enum and tab union is a breaking
**application** change unless an explicitly negotiated representation prevents
old readers/writers from seeing it. The session-kind change now allocates
application **27.0**, requiring a coordinated frontend/daemon update. Application **28.0** adds the huddle tab variant. Desktop persistence **4**
migrates versions 2/3 and the preload advertises huddle support; older writers
must not erase huddle content. Maintain these boundaries after reading
[PROTOCOL.md](../../../packages/shared/PROTOCOL.md).

The private runtime protocol has a separate compatibility boundary. Prefer an
optional role/capability extension that leaves old agent messages and retained
records unchanged; route new huddle messages only to capable owners. If a new
runtime major is unavoidable, the new daemon must explicitly support both old
agent owners and new huddle owners. Include huddle records in candidate capability
checks, host-update adoption evidence, interruption review, shutdown checkpoints,
installation/removal and release collection. An unsupported replacement daemon
must be rejected before disrupting running huddles.

Initial execution/control is local/SSH, matching puddlang. A plugin is not an
implicit remote transport or HTTP listener. Remote/mobile huddle execution needs
separate connector allowlist, profile authority and encrypted-envelope work;
until then reject it explicitly and keep ordinary remote session listings usable
through the chosen application compatibility boundary. Do not leak source,
private replies, account secrets or host-control evidence through status events.
