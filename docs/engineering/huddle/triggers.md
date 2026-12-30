# Huddle · Triggers and completion delivery

[Back to CLAUDE](../../../CLAUDE.md)

Optional huddle `timers: 1` supports fixed-duration interval triggers. Keep owner
scheduling under `runtime/huddle/triggers/`, durable progress in `state/intervals.ts`
and shared contracts under `runtime/huddle/triggers/`. Event admission and schedule
progress commit in one ledger transaction. One deadline timer serves at most 32
interval nodes; cap each wake-up at 64 admissions, charge retained timer memory and
share graph budgets. Stop timers before lifecycle waits and on persistence failure.
Validate selected/live timer support before launch/Apply, preserving old owners.
New arming generations reset anchors; never catch up stopped time or replay an
admitted occurrence. Reuse the source-location check before autonomous admission.
Optional `filetree: 1` supports bounded regular-file observation. Keep watches,
scans and lifecycle under `runtime/huddle/triggers/filetree/`; retain two bounded
snapshots and batch progress per source in `state/filetrees.ts`. Reuse explicit
resolved worktree bindings; never observe renderer-selected paths directly. Do not
follow symlinks or include Git metadata/huddle definitions/declared output paths.
Notifications invalidate snapshots; they are not exact edit events. Advance batch
progress only with durable admission, preserve pending observations on queue/storage
refusal and never replace a pending scan before draining its batches. Start/Resume
and armed Apply create fresh baselines. Stop/failure cancels watches/timers and
fences in-flight scans before admission. Keep scan capacity charged until settlement;
a stalled scan must prevent clean owner shutdown, never release live claims.
Migration 47 adds bounded host session observations under `huddle/triggers/sessions/`.
SQL triggers commit them with session/audit writes; retain epoch/head/loss floor even
when history is removed. Never backfill old statuses as new events, silently rebase
an expired cursor, copy arbitrary audit payloads or equate waiting_input with an
exact turn completion. Bound rows/pages and keep resource scoping in the private
reader. Optional `sessionEvents: 1` enables Session lifecycle nodes. Keep delivery
under `huddle/triggers/sessions/`, source cursors in owner `state/sessions.ts`, and
source lifecycle in `triggers/sessions/`. Capture a fresh host baseline immediately
before reviewed Arm/Apply; reconnect resumes retained cursors. Commit each page and
its admitted roots together, re-observe after lost replies, and fail visibly on gaps.
Stale generation/cursor requests must not fail a newer activation. Participate in
maintenance drain and recheck exact owner/project/worktree scope before delivery.
The separate native-turn source feeds Turn completed nodes; richer source health
remains unfinished. No new public route.
The completion admission core lives in owner `state/completions.ts`, with contracts
in shared `runtime/huddle/triggers/completions.ts` and binding resolution in owner
`triggers/completions/`. Pin runtime incarnation, selected placement, native segment
and conversation; commit contiguous durable pages and roots atomically. Never
rebase a same-generation cursor or admit automated/unknown completions as fresh
roots. Bounded native feedback needs same-execution causality and ask-result
deduplication. Optional `completionEvents: 1` now gates private source/page/unavailable
requests and Arm/Apply baselines. Validate baselines before changing intent; reject
stale sources before failing a current subscription. Charge subscription and page
workspace separately, release on Stop/Interrupt/failure, and fence asynchronous
refresh continuations by lifecycle epoch. The scheduler, feature gate, source capture
and editor share `coreHuddleComponents`. Optional `completionPlans: 1` gates read-only retained
or proposed activation plans. Keep host target validation and baseline capture under
`huddle/triggers/completions/`; inspect native owners before/after durable reads,
recheck authority and exact targets after awaits and before one lifecycle send.
Busy observation does not require ask readiness. Never issue new plan requests to
older event-only owners, follow a replacement native conversation or rebase a gap.
Automatic delivery lives in `huddle/triggers/completions/dispatcher.ts`. Observe
fresh durable source cursors before delivery and after lost acknowledgements.
Use one active-subscription host timer, at most four concurrent owner scans and
four page passes; inactive huddles add no polling. Retry disconnected, refused or
undurable observations with bounded backoff; confirmed identity changes/gaps fail
the exact subscription without rebasing. Maintenance fences and drains before
runtime observation closes. Completion nodes are in the public catalogue; host
launch/Apply requires both event and plan capabilities. Resolve targets as observed
live agents with explicit worktrees, without requiring an automated ask bridge.
Oversized JSON envelopes fail without truncating replies.
