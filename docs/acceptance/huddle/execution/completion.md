# Completion subscriptions and native turn capture

[Back to huddle](../README.md)

## Implemented: completion node authoring and public execution

`puddle.trigger.turn-completed@1` now belongs to the shared built-in catalogue used
by source capture, the editor and owner execution. The temporary private catalogue
has been removed. Add node exposes **Turn completed**; its inspector uses existing
explicit worktree/live-agent selectors and displays the component description.
Terminal, archived and huddle placements are excluded. Saving never arms the graph.

Host binding resolution treats this source as observation, so no automated ask
bridge or idle-agent control readiness is needed. Before launching or applying a
completion graph, host admission requires both completion-event and read-only plan
capabilities. Existing event-only owners retain their private protocol compatibility;
ordinary agent/terminal sessions and other graph features are unchanged. Arming
still verifies a connected exact native source and provider availability.
No new public route, database migration or protocol version is introduced.

An isolated integration now exercises the actual authoring inspection and HTTP
Start/Interrupt/Resume/Stop handlers with a staged huddle release, a separate
hook-based fixture agent owner, native source journal, real application database,
reconciliation and completion dispatcher. It verifies both missing-capability
launch refusals before dispatch, exact reply routing through a captured script,
and exclusion of paused native history on Resume. Provider signals are simulated;
this is not installed-provider or native-supervisor acceptance.

Headless Chromium verifies adding the node, required empty worktree/agent fields,
live-agent choices, exclusion of an archived terminal, the description, and saving
literal bindings without executing a lifecycle command. See
`packages/web/test/huddle/completions.browser.mjs` and
`packages/daemon/test/huddle/triggers/completions/execution.test.ts`.

Verification: **176 tests passed across 38 files** for shared contracts, huddle
authoring/control/lifecycle, completion and session dispatch, and web graph helpers.
The completion editor headless check passed against the UI-only preview.
Shared/daemon/CLI TypeScript builds, web typechecking, repository ESLint/Prettier,
semantic colour/contrast and diff checks passed. The staged-release test requires
current shared build output; its initial stale-build failure was resolved by
building that output before rerunning. The final regression run also includes the
updated catalogue expectation and project source files in the launch fixture.

## Implemented: automatic native completion delivery

Production daemon composition now starts and closes
`huddle/triggers/completions/dispatcher.ts` alongside the existing session feed
dispatcher. It discovers supporting huddle owners and reads their durable source
cursors before delivering native pages. Each source remains pinned to its exact
runtime incarnation, placement, segment and native conversation. Retained node,
profile, project, worktree, definition and owner authority are checked before
delivery; asynchronous reads repeat the authority and target checks.

One host timer observes active subscriptions at a one-second cadence. Inactive
huddles stop polling; lifecycle changes and native reconnects wake observation.
At most four owners scan concurrently, with four page passes per scan and eight
sources per owner. Reads are sequential within a scan and use the existing bounded
native pages. An unchanged native head needs one inspection and no page read.
The dispatcher has no per-view timer and does not start or prompt agent sessions.

Disconnects, refused observations and pending persistence retain the cursor and
retry observation with backoff capped at 30 seconds. A confirmed scope/identity
change or retention/epoch gap fails the exact subscription visibly. Nothing
silently changes its baseline. Lost delivery acknowledgements require observing
the owner's durable cursor before another delivery. Automated and unknown-origin
completions advance that cursor without creating fresh execution roots.

Maintenance pauses fence in-flight reads and drain delivery while runtime
connections remain available. Shutdown closes admission and drains before closing
runtime observation. A lifecycle notification arriving during a released pause
still gets a fresh inspection; work from the old pause epoch cannot deliver.

Verification: **65 tests passed across 11 files**, covering automatic captured-script
execution, lost acknowledgement without duplicate admission, dispatcher replacement
catch-up, maintenance fencing and phase ordering, transient disconnect/persistence,
confirmed identity/retention failures, stopped-owner inactivity, baseline capture,
owner lifecycle and legacy capability gates. Integration uses real isolated huddle
owner processes and the real native journal with a controlled native transport.
Shared/daemon/CLI TypeScript builds and repository ESLint, Prettier and diff checks passed.
It does not establish real-provider, native-service, SSH or reboot acceptance.
Public catalogue/editor enablement is covered above; same-execution native feedback
remains unfinished.

## Implemented: host completion baseline capture

Optional `completionPlans: 1` adds private read-only `completion-plan`. It returns
at most eight resolved node/session/worktree selections, the retained activation
and revision, and the current generation. A proposed Apply activation can be
inspected without changing intent. Resume plans come from the retained activation,
not stale launch settings. Older `completionEvents: 1` owners remain compatible;
controllers require the separate plan capability before requesting it or capturing
baselines through this path. No application/runtime/remote or ledger version changes.

Production host controls now compose `huddle/triggers/completions/baselines.ts`
after queued review for Arm and armed Apply. Stopped Apply stays inactive. The
capture checks the exact huddle owner connection/identity, project/profile,
unarchived placement and definition location. Plans must match the reviewed
generation and intended activation. Failure leaves lifecycle intent unchanged.

`reader.ts` pins the selected agent's owner incarnation/launch, placement, worktree,
native conversation and segment. It requires native-source support on runtime 1.2+
and the provider's explicit availability; terminal placements, foreign scope,
archived targets/projects, Stop intent and pending identity persistence are refused.
The reader performs inspect, durable source read and reinspection, rechecking caller
authority and target identity after each await. It neither prompts nor restarts an
agent and can observe a busy agent without requiring automated-turn readiness.
Pending source persistence and unexpected baseline/epoch changes cannot arm a source.
All captured targets receive another synchronous check before the lifecycle send;
a lost read never authorises a mutation or retry. Public capture failures return a
bounded conflict without exposing private filesystem errors.

Automatic native-event dispatch and editor enablement are covered by the later
milestones above. The reader supports retained page reads, preserving explicit gaps
without rebasing. Tests use controlled native observation clients plus real isolated huddle
owners; they do not establish live provider, native supervisor or reboot acceptance.

Verification: **145 tests passed across 30 files** in the broader huddle control,
controller, completion and shared-contract run. After adding the separate plan
capability, **51 tests passed across 8 files** in the final focused run. Coverage
includes read-only retained/proposed plans, busy-agent observation, authority/native
identity changes at each awaited read, undurable baselines, old-owner request gating,
final dispatch checks and real owner arming with a captured target. Shared/daemon/CLI
TypeScript builds and repository ESLint, Prettier and diff checks passed.

## Implemented: owner completion subscription protocol

Optional `completionEvents: 1` now exposes private `completion-sources`,
`completion-events` and `completion-unavailable` controls. Arm and Apply accept
optional bounded `completionBaselines`; completion graphs require one exact baseline
per declared node before becoming armed. Baseline/resource validation runs before
changing lifecycle intent, so a rejected Arm or armed Apply preserves the previous
activation and subscriptions. Resume and armed Apply establish fresh generations.
Old owners remain supported; candidates lacking the capability cannot adopt owners
that require it. Application 28.4, ordinary runtime 1.2, remote 5, database 47 and
huddle owner/ledger contract 1 are unchanged.

Owner lifecycle and memory admission live in `triggers/completions/controller.ts`.
Active subscriptions hold a 256 KiB managed allowance; each synchronous page admission
separately reserves validation/encoding workspace based on the bounded request size.
The existing transport owns queued request memory. Refusals retain cursor state,
and Stop/Interrupt/failure release subscription capacity. Each page rechecks the
definition location and canonical worktree. An exact current source is required
before entering the failure-reporting path: stale activation/generation/cursor
deliveries cannot poison newer subscriptions. A genuine current gap or unavailable
source stops automatic admission visibly. Owner refresh continuations check their
lifecycle epoch after asynchronous scans before enabling subscriptions.

The scheduler and feature gate share the completion contract (now in the public
`coreHuddleComponents` catalogue after the later enablement milestone). A successful external completion
drives a captured script through an independently running owner when supplied by
the private controller. The subsequent host capture milestone above adds target
validation and queued baseline capture. Automatic native-source delivery and editor
enablement are covered above; bounded native feedback opt-in remains unfinished. Delivery must never
admit pages whose persistence is pending. The existing ask-result feedback template
is unchanged.

Verification: **146 tests passed across 32 files**, including independent-process
completion execution and controller replacement, invalid Arm/Apply preservation,
fresh Resume/Apply cursors, stale failure rejection, visible retention gaps, old
owner controls, managed memory refusal/release and capability adoption. Existing
huddle owner, controller, scheduler, routing, session-trigger and shared-contract
tests also passed. Shared/daemon/CLI TypeScript builds and repository ESLint,
Prettier and diff checks passed. The first integration
run exposed a missing scheduler catalogue entry; the passing run includes its fix.

## Implemented: completion subscription admission core

The internal `runtime/huddle/triggers/completions.ts` contracts describe eight
bounded node subscriptions, each pinned to the exact target runtime identity
(including incarnation and launch), selected placement, native conversation and
segment. The selected placement can differ from the runtime's original launch
placement. Definition resolution requires explicit literal/variable session and
canonical worktree bindings. Baselines must match the huddle profile/project and
resolved resources; the owner cannot subscribe to itself.

`runtime/huddle/state/completions.ts` retains eight reusable `completion-sources`
slots in the existing private ledger. Initialisation requires the exact retained
activation. The same generation preserves progress and refuses target changes;
a new explicit arming generation permits a fresh target and cursor. Scope changes
partway through initialising multiple sources roll back the whole transaction.

Admission validates an unfiltered, contiguous native page and exact record scope.
Pending persistence, epoch/retention/ahead gaps, missing positions and changed
placement/segment/native identity cannot advance the cursor. Only successful
external completions create root executions. Started/failed/interrupted records,
automated completions (including known huddle origins) and unknown-origin results
advance source progress without creating a root or spending its daily budget.
Automated feedback must eventually continue the original bounded execution; this
core does not allow automation to reset limits by starting another root.

Each page's cursor and all admitted roots commit together. Queue/storage refusal
and an oversized result roll back the whole page. The emitted data includes exact
native identity, observed time, origin, reply, runtime and worktree. The existing
256 KiB **encoded JSON value** limit includes that envelope and escaping, so a
native reply within its own 256 KiB text limit can still be refused; it is never
silently truncated. Reopening the ledger retains progress, and graph start retains
its existing single-admission semantics after a lost acknowledgement.

This milestone established the internal admission core; the later milestones above
enable `puddle.trigger.turn-completed@1` in the creation catalogue.
The subsequent owner protocol milestone above adds private
delivery/lifecycle/resource admission without a protocol/database version change.
Host-authorised baseline capture and live target/provider availability checks are
covered by the subsequent milestones above, including automatic delivery and editor
settings. Explicit bounded native feedback routing remains unfinished; the
admission-core tests do not establish those missing paths.

Verification: **97 tests passed across 17 files**, including 16 new completion
cases plus existing huddle revision, state, routing, scheduler, definition and
session-trigger integration suites. Cases exercise atomic rollback, ledger reopen,
lost-reply observation, exact scopes, variable bindings, baseline changes, missing
history, persistence refusal, envelope limits, automation suppression and admission
into the real captured graph. Shared/daemon/CLI TypeScript builds and repository
ESLint, Prettier and diff checks passed.

## Implemented: interactive Codex native turn observation

`agents/codex/turns/` observes exact native `turn/started`, final agent messages and
`turn/completed` events on the existing app-server connection. Commentary and side
threads do not become replies. A correlated injected `turn/start` response also
proves admission; final completion still needs the native completion notification.
Early results wait for the matching RPC identity before receiving immutable
ask/huddle attribution. External turns carry no automation context. Cancellation,
human takeover and native switches cannot turn late automated results into human
input or donate a later ask's identity.
Interruption ends the admitted observation; it is not proof that the native process stopped.

Optional source capacity is separate from essential ask/result retention: at most
64 unanswered contexts/512 KiB, eight active buffered source turns/8 MiB and 128
recent terminal ids/2 MiB. Replies remain bounded to 256 KiB. Missing admission,
lost scope and refused retention report gaps. Lost attribution makes subsequent
unmatched origins unknown instead of guessing external input. Buffer refusal and
observer failure do not stop the ordinary PTY or replay a command.
Contradictory/malformed acknowledgements and returning to a conversation whose
pending request lost its original scope also retain unknown attribution.

Independent owners provide a trusted synchronous `receiveSignal` adapter callback.
Codex delivers identity/status in native frame order, finishing the old observation
before switching the runtime segment. Each frame retains its observation position
through capacity pauses, so resumption does not repeat the already-observed prefix.
Legacy contexts retain loopback HTTP lifecycle delivery but do not advertise this
Codex source. Require a connected control channel bound to the exact thread before dispatch.
No application/runtime/remote protocol or database/ledger format changes are added.

Tests cover human/native turns, duplicate outcomes, early completion, both cancellation
orders, human takeover before acknowledgement, native switches, missing admission,
reply overflow, bounded unanswered contexts and memory refusal. Real WebSocket
fixtures use an isolated native-protocol executable to prove multi-conversation
batch ordering, no private RPC leakage and partial-capacity retry progress. An
independent-owner fixture retains external completion while disconnected and exact
huddle attribution after controller replacement through the production Codex bridge.
These fixtures do not call installed Codex or establish native-provider acceptance.

Verification on 2026-11-08: the agent/runtime-execution/huddle-operation/programme
regression run passed **361 tests in 56 files**, with four opt-in native tests skipped
across three files. After the final ambiguous-attribution safeguard, all **34 tests
in six Codex control, buffering, signal, bridge and owner files** passed again.
Shared/daemon/CLI TypeScript, repository ESLint, formatting and diff checks passed,
with scoped checks repeated for the final edits.

Huddle completion subscriptions/delivery and editor controls are covered by the
later milestones above. Live provider, SSH and reboot acceptance remain pending.

## Implemented: headless native turn observation

The existing Claude Code, Codex, Gemini CLI and OpenCode headless drivers now feed
the native-turn stream. `agents/headless/native-turn.ts` retains immutable admitted
ask/huddle context for one command invocation. `command:<uuid>` is the exact private
invocation correlation, explicitly not a provider-issued turn id. Every headless
invocation is automated; absent caller context remains unknown.

Native conversation identity is bounded and must bind before observations are
published. A successful result alone does not complete the source turn: exit 0 is
also required. Cancellation after a result but before exit remains interrupted;
missing results, nonzero exits and provider errors remain failed. Binding failure
keeps later asks unavailable rather than reusing an unbound native ref. Interruption
before binding produces a gap when an exact ref is known. Missing native identity
does not fabricate a placement or a completed turn. A managed 4 KiB observation
charge is released with the settled ask; capacity refusal and optional observer
errors do not own the ordinary command's lifetime.

Provider decoder fixtures execute through the real private terminal bridge, covering
two distinct correlated turns, immutable attribution, missing caller context,
native result/exit ordering, cancellation, delayed/rejected binding, disposal,
memory refusal and bounded identity. Independent owner fixtures use the same
headless control and a fixture executable to retain success or interruption across
controller disconnection/replacement with the original huddle origin. These do not
use installed provider CLIs or establish native/SSH/reboot acceptance.

Verification on 2026-11-08: **75 tests in 18 files** passed across runtime execution,
programme replacement and huddle-operation suites. The final headless bridge,
observation and independent-owner recheck passed **41 tests in four files**, including
failed-binding admission, oversized native identities and observer failure isolation.
Shared/daemon/CLI TypeScript, repository ESLint, formatting and diff checks passed.

Huddle completion subscriptions/delivery and editor controls are covered above.
Application/runtime/remote protocol versions and
database/ledger formats are unchanged by this provider integration.

## Implemented: native turn source retention

This milestone established the source foundation for selected-agent completion
triggers; the later milestones above enable **Turn completed**. Agent/terminal runtime protocol **1.2**
adds private `native-turns` reads and optional source status/provider availability.
Application 28.4, database 47, remote protocol 5 and huddle owner/ledger contracts
remain unchanged. No new unsolicited ordinary-runtime event is introduced, and
ordinary event acknowledgement cannot discard native source history. Older owners
remain usable for existing operations; callers must inspect protocol and explicit
`agent.native_turn_events: 1` before relying on this observation path.

`runtime/state/native-turns/` owns `native-turns.json`, with exact owner identity,
epoch, monotonic head, loss floor and at most 128 records/2 MiB (including encoded
JSON escaping). Private pages contain at most 16 records/2 MiB. Records retain native
conversation/turn ids, segment id, currently bound Puddle session (null before
placement adoption), owner observation time, outcome and attribution. Hook-derived
turn ids correlate native admission/completion; they are not claimed to be a
provider-issued id where that provider supplies none. Replies are bounded to 256 KiB.

The hook-based InteractiveControl used by supported Claude Code, Gemini CLI and
OpenCode integrations now emits started/completed/failed/interrupted observations.
Foreign conversations and unmatched turns never become successful completions.
Repeated active starts and retained outcomes do not create duplicates. Missing
native admission followed by completion marks a gap; late completions of retained
interrupted/completed turns are ignored. Missing reply data is a failed observation.
Human input, cancellation, replacement turns and native conversation switches end
the previous observation. Native-provider versions still need the existing adapter
support checks and live acceptance; fake hooks do not establish installed-provider
behaviour. Unsupported adapters do not advertise the availability flag.

Automated `start-turn` requests may carry huddle/execution/operation ids from the
trusted host caller, gated to protocol 1.2+. Immutable context follows the admitted
ask into its adapter and survives cancellation. A later active ask cannot donate
its identity to an earlier callback. External turns are explicit; automation without
known context is unknown. No prompt, nonce or environment is retained in this stream.
Rejected asks whose native start has not arrived retain up to 64 bounded, managed
attribution records in the hook control. Delayed acknowledgement retains the original
context and records interruption, never a successful result for the ended ask.
If this attribution history cannot be retained, subsequent unmatched starts report
a gap and unknown origin instead of being labelled human input.
Future huddle delivery must suppress automation/unknown echoes by default and use
explicit bounded feedback opt-in, as required by the roadmap.

Retention and write buffers spend the owner memory allowance. Record or byte
pressure evicts bounded oldest history with a durable conservative loss floor;
invalid/conflicting observations and capacity refusal also report loss. Disk/write
capacity failures remain `persistencePending` and retry with bounded backoff.
A page with pending persistence cannot establish durable huddle admission. Source
failures do not terminate the ordinary agent or reset essential turn dispatch.
Writes use a separate bounded atomic-file slot, preserving normal runtime journal
and checkpoint ownership. Close drains native observation persistence after adapter
shutdown; passive reads validate exact owner identity and byte bounds.
Runtime storage inventory accounts the source file as metadata and its single
atomic-write slot as temporary storage; classification does not grant reclamation.

Evidence includes actual private-file persistence, independent reader
cursors, byte/count eviction, duplicate/conflicting observations, malformed outcomes,
write failures/backoff, concurrent append during flush and memory refusal. Interactive
control tests cover external turns, exact automated matching, takeover, cancellation,
conversation switches, missing replies, delayed acknowledgement after timeout or
interruption, and attribution retention exhaustion. Isolated independent-owner tests send
native hooks while the controller is absent, reconnect and read retained completion,
acknowledge ordinary events without consuming it, and verify exact huddle attribution,
cancellation origin and unmatched-completion gaps.

Verification on 2026-11-08: a fresh final execution/interactive-control/huddle-operation
and native-schema run passed **105 tests in 20 files**, including cancellation before
native acknowledgement and the two-agent feedback fixture. Storage inventory/retention
checks passed **28 tests in two files**. Shared/daemon/CLI TypeScript, repository ESLint
and formatting passed, followed by scoped checks for the final edits.
The broader runtime/agents/huddle/updates/shared run passed **1,423 tests in 230 files**
with 13 tests skipped across nine files. Five newly added attribution cases saw an
earlier transformed control module in that running process; all passed in the fresh
final run above. Its separate resource-ceiling suite could not collect because this
checkout lacks `docs/reports/persistent-runtimes/resources/2026-11-04-native.json`
and the other recorded native report fixtures. This remains missing regression
evidence; no fabricated resource report or native acceptance result substitutes for it.

Pending: scoped native
source subscriptions/delivery into huddle owners, the completion-node UI and bounded
feedback/echo policy, stopped-source inspection and full provider/SSH/native/reboot
acceptance. Unreceived hooks cannot be reconstructed; detected missing admission is
a gap, never a fabricated completion. Owner crash is a separate incarnation/recovery
boundary, not automatic continuation of this process.
