# Terminal generations, attention and process ownership

[Back to SPEC](../../../SPEC.md)

Migration 032 records terminal generations per segment and explicitly selects each
placement's terminal owner. Runtime launches/switches update that selection in the
same transaction; a later legacy spawn records its own ownership instead of
mistaking old external history for its current screen. Existing application
WebSockets now attach to adopted owners for snapshots, input and resize. Each
viewer retains its exact placement, segment and generation. Snapshot cursors
exclude already-rendered output; bounded queues, disconnects and native switches
require fresh attachments. Input is ordered, bounded and split at UTF-8 boundaries;
an uncertain chunk abandons remaining queued input without replay. Authority is
rechecked after snapshot work and before each mutation. Historical placements
read their validated immutable checkpoints and reject input/resize.
Adopted owners now handle extra-shell creation/termination, captured-environment
purge and explicit session/project stop/archive. Per-runtime control queues retain
the caller's original placement and recheck its request lease before dispatch.
Shell creation inspects owner inventory and capture policy; captured values come
from the owner. Purge returns the exact owner count and waits for the retained
clear observation to commit. Migration 033 records stop intent before dispatch;
a lost acknowledgement is observed without retransmission, and explicit stops
suppress automatic recovery. Archive requires a complete clean owner exit,
including shells remaining after the main PTY exits. Worktree removal refuses
external bindings without confirmed clean exit/descendant cleanup, even with force.
Resume and migration still reject live external ownership with
`runtime_reconciliation_required`. Inspection alone never acknowledges events or
treats a connection failure as permission to retire an owner.
Port discovery now inspects authenticated owners for main/shell and provider-sidecar
roots, excluding their advertised internal ports. The existing local/SSH proxy
uses those results. Cached scans expire immediately on owner disconnect, terminal
or provider-state changes and native switches; scans also recheck the committed
placement after asynchronous process inspection. Historical, unbound or unreachable
owners never fall through to stale recorded PIDs or legacy PTYs. Cached owner
references are bounded across old placements. No new application/remote shape is
needed for this integration.
Independent owners also answer OSC 10/11 colour queries directly through their
PTY manager. Launch context seeds the last frontend-reported foreground/background
before spawning; adopted owners converge newer reports through private,
placement-fenced theme changes. Owners keep their colours through controller loss,
and a daemon with no new report does not clear them. Extra shells share the same
owner colours. Reconciliation inspects after a lost acknowledgement and skips
older owners whose state omits theme support. The existing application WebSocket
theme message and its last-report-wins policy are unchanged.
Provider owners retain one current attention condition with a stable UUID, native
segment and timestamp. Working again, a native switch or deliberate stop clears
it; unexpected main-agent exit replaces it with an exit condition. This is
replaceable owner state, not a historical notification journal. Migration 038
commits the inspected condition and a durable delivery claim per runtime, with
monotonic observation cursors. After reconciliation settles, the daemon delivers
only a current condition at most five minutes old through the existing
profile-filtered notification and connector paths. It rechecks placement, stop
intent and status after bounded preview work; claims precede emission, so restart
does not duplicate alerts. A crash after the claim can lose a notification; no
delivery acknowledgement or automatic resend is implied. Native previews remain
adapter-owned, with an exact-condition private terminal preview as fallback.
No preview body enters runtime metadata or public audit events. Peer agents X17
adds quiet notifications for chats another chat started (`peers/attention.ts`).
A `waiting_input` condition with no usage limit, no open prompt and no owner
takeover is claimed and never told when the last peer ask sent on that runtime
ran in the condition's segment, its retained turn result is completed, failed
or cancelled, and the condition came at or after the ask and no later than 10 s
after it settled. A permission wait, a limit, an exit, a turn the owner's input
ended and a later turn of the owner's own still notify. Every other notification
of such a chat starts its body with `Peer of "<caller title>": `, within the
same 256-character bound. A failed check notifies as before. Terminal owners
reuse the foreground-agent monitor with process inspection restricted to their
main PTY. The optional private `terminal_agent` hint is transient; the daemon
exposes it only from the selected, connected owner. Explicit busy evidence arms
one idle alert, while a successful process scan can prove child exit even when
the shell remains running. Suspension, backgrounding and failed inspection clear
the hint without claiming exit. Extra shells cannot own the hint, and monitoring
never changes placement kind/status or adopts a native conversation. Foreground
agent exit conditions use the same retained attention and fenced delivery path;
deliberate stops remain silent.
Main-terminal OSC 0/1/2 titles now enter the owner's retained observation journal
with exact segment and terminal generation. The parser retains at most 4 KiB of
an unfinished sequence and resets at native switches; existing de-animation and
80-character display normalisation apply. Repeated titles coalesce only within
observation runs, never across lifecycle/control boundaries. Reconciliation
commits each title to its own placement with the observation cursor, preserving
user overrides and native conversation titles. Extra shells cannot rename the
placement. Existing session invalidation updates connected frontends.
Default daemon composition routes terminal and interactive/headless agent
creation/resume through `RuntimeLauncher`, using `installed: true` to resolve
`runtime-current` anew on each launch. Explicit dependency overrides support
isolated tests; `runtime: false` is reserved for legacy migration fixtures. Resolve the release directory once,
read bounded version/protocol metadata and pin Node plus the entry point inside that
same tree. Incompatible majors and incomplete selections fail before intent or
command construction. Persist the selected build's actual protocol, including a
compatible newer minor, for exact adoption checks. The launcher writes a private validated
launch context and SQLite intent before one supervisor dispatch, holds a launch
claim through adoption, and waits for authenticated, reconciled readiness. Recovery
and service removal cannot retire a launch while that claim is held. A lost dispatch
reply is inspected without replay or fallback spawning; shutdown drains launches
before closing application writers. New owners retain the daemon environment below
captured values and command overrides, plus private shell-hook copies reused by
later shells. Missing pinned copies never fall back to mutable daemon hooks.
Interactive launches retain adapter-declared preset conversation ids separately
from resume refs. Providers that mint ids retain a bounded pre-launch snapshot in
private context; explicit recovery excludes those ids and refuses ambiguous new
candidates. Late discovery and resume recovery also hand the adapter that snapshot
as `priorRefs`, so an adapter that adopts only an id it saw appear (Antigravity)
can tell a new conversation from an older one. An unreadable record gives no
snapshot, and such an adapter then recovers nothing. An owner binds no ref for an
agent without a lifecycle channel, so for an adapter with `refsBySnapshot` the
daemon runs that late discovery itself while the session runs (K23 review): in a
10-second window after each fresh launch, holding the next launch of the account in
that folder until it ends, then after each line typed into the agent's terminal
(attempts over 30 seconds) and on each status change, an exit being the last look.
A session that synchronises natively (`native_sync: full`, K24) has its lifecycle
channel name the conversation, so nothing captures during its launch window and
the window looks only at its end. After that the capture stands in only while no
hook has named the conversation (K24 review), so a hook that never fires still
leaves the placement its ref. A known risk remains: if the owner loses the first
`SessionStart`, the capture binds that conversation and a later hook names another
in the same segment, the reconciler refuses that event.
It never claims, live or at a Resume, a ref that another placement of the account in
that folder could have opened: one with no ref, not archived, launched by an owner
whose snapshot is unreadable or lacks the ref. Archiving that placement lifts the
refusal. Live rebinding uses only the owner's exact lifecycle journal. The owner
determines `native_sync` from its prepared integration and native binding, including
after offline switches. Controllers never infer support from journal events alone. Confirmed failed launches reconcile
their final records without another dispatch. Headless launches leave new native
identity unset until the first structured provider turn binds it.
Migration 035 stores private `puddlang_runtime_turns` mappings from run/operation
to exact runtime, turn, placement, segment and expected native ref before dispatch.
Profile and active-run checks precede dispatch and outcome consumption. Turn ids
increase across both owner observations and reserved operations; duplicate runner
operations are rejected. Lost admission replies trigger observation without prompt
replay. Callers consume committed private results. Daemon shutdown interrupts the
programme while preserving accepted owner turns; explicit cancellation targets only
the original turn/placement. Restart recovers the outcome without resuming the
programme. Migration 036 records `puddlang_runtime_spawns` in the same transaction
as its placement, then binds the exact runtime alongside launch intent. Durable
`puddlang_stop_requests` fence future spawns even if cancellation arrives before
placement creation. Undispatched programme placements become interrupted on boot
without automatic resume. Explicit manual resume remains available and does not
transfer programme ownership to the replacement. Cancellation and failed-spawn
cleanup target the recorded owner, including after a lost launch response;
`runtime_cleanup` programme events list unconfirmed runtime ids. Explicit repeated
cancellation retries those recorded stops; boot never replays uncertain stops.
Migration 037 marks private outcomes consumed only when their exact authorised
programme caller reads them, retaining recent results until capacity is needed.
Admission and reconciliation reclaim the oldest consumed terminal outcomes within
128 records/16 MiB per owner; running and unread outcomes remain protected.
Admission reserves worst-case encoded reply space before provider dispatch. Failed
intent or observation commits roll back reclamation. A separate durable turn
watermark prevents reuse after result or programme-history removal. Consumption
does not assert delivery to the runner, resume a programme or expose its reply in
public events. Full unread retention refuses new asks before dispatch. Migration
040 adds explicit, fingerprint-bound read/discard dispositions for finished runs.
Migration 041 adds host-wide accounting for 8,192 retained/reserved outcomes and
256 MiB of charged result JSON/reservations, alongside the per-owner limits.
Only confirmed unused reservations or outcomes proved absent by complete fenced
retirement evidence can release unused charges; uncertain work stays protected.
Bounded maintenance reclaims consumed outcomes without deleting their mappings,
watermarks or disposition audit. These are managed result capacities, not a bound
on physical SQLite storage.
Code-execution terminals use that same independent owner path, including their one-shot
command followed by an interactive shell. Migration 034 stores each canonical
managed run directory in `runtime_code_runs`, keyed by runtime id, atomically with
launch intent. Cleanup consults these references after daemon replacement and
retains files until that exact owner exits cleanly; failed/interrupted/unavailable
owners remain protected. External exit observation replaces legacy PTY callbacks
for those runs. Explicit terminal resume creates a shell and never repeats the
programme. The usual five completed-run retention limit excludes protected runs.
The transactional daemon updater preserves independent owners on supported
supervised hosts. Host-session fallback retains its explicit lifetime limitation;
native supervisor/provider and SSH/logout/reaper acceptance still govern the
continuity claims for those environments.
