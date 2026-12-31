# Native turn observation and completion delivery

[Back to SPEC](../../../../SPEC.md)

Ordinary agent owners retain `native-turns.json` separately from their essential
controller event journal. `runtime/state/native-turns/` bounds it to 128 observations
and 2 MiB, with epoch/head/loss floor and independent cursors. Private `native-turns`
reads return at most 16 records, explicit gaps and persistence status. Ordinary event
acknowledgement cannot reclaim this stream. Buffered records and write snapshots
spend managed memory; failed retention advances a visible loss floor, while failed
persistence remains pending and retries with backoff. These failures do not own
agent PTY lifetime. The new state fields are optional, ordinary event kinds and
launch seeds are unchanged, and old controllers remain compatible.

Hook-based interactive controls report exact started/completed/failed/interrupted
turns. They reject foreign native identities, deduplicate active starts and terminate
observations on human takeover, cancellation or native conversation changes. A late
completion cannot become the old ask's successful result. An unmatched completion
marks missing source history unless its terminal outcome remains retained. Records
carry the exact native-hook turn/conversation id, segment and currently bound session
(or null before placement adoption), observed time, bounded result and origin.
`start-turn.origin` carries optional huddle/execution/operation ids only to runtime
1.2+; immutable ask context is captured by the adapter at admission. Unknown origin
is explicit, never guessed from a currently active ask. The adapter records
no successful completion for an ask acknowledged after it ended: bounded retired
attribution retains its origin and marks interruption. Attribution-capacity loss
marks a gap and unknown origin for subsequent unmatched starts. The adapter advertises
`native_turn_events: 1` only when its exact observation path exists. Huddle
native-completion delivery is described below; this source foundation alone
does not enable a public completion trigger or claim native/reboot acceptance.
Headless controls now report the same stream for all four existing provider drivers.
Each native invocation uses its private `command:<uuid>` correlation key, not a
claimed provider-issued turn id. Native conversation binding precedes publication;
successful completion requires both a native result and process exit 0. Immutable
ask context identifies automation. Cancellation emits interruption even if a result
already arrived; failed binding closes later ask admission and cannot assign the
result to an unbound placement. A bounded managed observation charge reports a gap
on capacity refusal without preventing the ordinary command from completing.
Interactive Codex uses `agents/codex/turns/` to correlate source turns with exact
injected RPC/native ids before classifying automation or external input. Bounded
unanswered contexts retain cancellation and immutable huddle origins; early native
results wait for attribution. Missing admission, exhausted buffers and lost scope
report gaps. Native conversation changes finish old observations before changing
the runtime segment. Trusted in-process signal delivery preserves this ordering,
including within native batches; a retained per-frame cursor prevents partial
capacity retries from replaying observed messages. Legacy loopback delivery remains
supported without advertising Codex source observation. Native-provider acceptance
remains pending; host dispatch now reads this source as described below.
An internal completion-admission core under `runtime/huddle/state/completions.ts`
now retains eight exact target/cursor slots. It commits contiguous durable pages
and external-completion roots atomically, rejects scope/generation changes and
never turns automated or unknown-origin results into fresh executions. Replies
must fit the existing huddle JSON envelope limit without truncation. Same-generation
reinitialisation preserves progress; a fresh arming generation can replace targets.
Optional `completionEvents: 1` now enables private owner source/page/unavailable
controls and Arm/Apply baselines. Validate targets before lifecycle mutation;
stale sources reject before the current-source failure path. Subscriptions and
admission workspace use managed memory, and lifecycle changes fence asynchronous
refresh continuations. The owner scheduler shares its captured component catalogue
with feature validation, source capture and the editor through `coreHuddleComponents`.
Turn completed nodes expose required worktree/live-agent settings; binding admission
uses observation authority without requiring an automated ask bridge. Optional
`completionPlans: 1` adds read-only plans for retained or proposed
activations, allowing Resume to use current settings. Host controls capture baselines
after queued review, checking exact owner/project/worktree/native identity and
runtime/provider source support before and after read-only inspection. Recheck all
targets before one lifecycle send; lost reads never authorise another action. Older
event-only owners receive no plan request. The daemon completion dispatcher now
observes supporting owners and delivers from fresh durable cursors, checking exact
scope/target authority around asynchronous native reads. Lost acknowledgements
require fresh cursor observation; disconnects, refused reads and pending writes
retry with bounded backoff, while confirmed identity changes/gaps fail visibly.
One active-subscription host tick, four concurrent owner scans and four page passes
bound polling; stopped huddles do not poll and idle native heads omit page reads.
Maintenance fences and drains delivery before runtime observation stops. Host
launch/Apply requires both completion capabilities; older event-only owners retain
their existing private protocol. Application 28.20 and optional `nativeFeedback: 1` add opt-in native-confirmed asks.
A script manifest names a completion-trigger parameter with `nativeCompletion`;
`agent.askNative()` waits for the ordinary ask receipt and its exact attributed
native event, using the existing agent lifecycle and completion feed. Private
`native-completions` evidence is reserved with operation intent and committed
with source cursors. Matching turn, conversation and reply digest resolve once
in the original execution; automated events never become fresh roots. Source
replacement, gaps and interruption reject waits without replay. Both event/result
arrival orders are supported. Editable prompt/review templates expose a completion
selector; normal graph feedback/turn/time limits still apply.
Ask/spawn admission now stores the exact caller identity in private ledger
`operation-origins`, atomically with operation intent and spawn cleanup reservation.
Each immutable format-1 record binds the operation key, parent execution and
invocation to the original runtime/incarnation/launch/profile/project/session/worktree.
It shares the ledger's record/byte allowance; capacity or identity refusal rolls
back all admission writes. Duplicate ids cannot substitute or discard recorded
provenance. Mailbox pages, receipt settlement and spawn cleanup use the recorded
caller even when a mailbox is reconstructed with a different current identity.
Legacy rows remain unchanged and use their original immutable launch identity;
future owner recovery must preserve that fallback rather than invent provenance.
No application/private-owner wire shape, runtime capability or ledger version
changes. This is a recovery prerequisite: replacement launch, old-child fencing,
subscription restoration and recovery-specific host receipt authority remain
unfinished, and no new restart/auto-start path is enabled.
