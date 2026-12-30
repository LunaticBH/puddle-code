# Huddle scheduling and trigger sources

[Back to SPEC](../../../../SPEC.md)

The scheduler starts isolated workers under root/node concurrency limits, wakes
on events/deadlines and releases idle graph caches. Interruption fences admission,
cancels queued roots and observes child exit; unknown termination blocks dispatch.
The optional `timers: 1` role capability adds interval triggers under
`runtime/huddle/triggers/`. One owner deadline timer admits bounded occurrences
without a renderer or daemon controller. UTC anchors and generation-scoped progress
live in `intervals/current`; event/cursor/schedule progress commit together. Start,
Resume and armed Apply start fresh schedules. Interrupt/Stop disarm; missing source
or exhausted admission stops the timer and reports owner failure. Coalesce, skip
and bounded catch-up describe missed timer occurrences, independently of graph queue
policy. Timers share host memory admission and execution/storage budgets.
Optional `calendar: 1` adds daily/selected-weekday IANA-timezone schedules and exact
one-off date/time nodes. `triggers/calendar/` uses daemon-only Temporal conversion:
skip nonexistent local times and choose the earlier repeated time. Calendar/date
state lives in `schedules/current`; progress/disposition and event admission commit
atomically. Calendar Resume excludes paused time and preserves the consumed instant
through clock rollback. One-off consumption persists within an activation; Apply
and a new Start create fresh activation intent and can fire a past date again.
A single timer serves all time sources, with bounded plans and a 366-day calendar
lookback; larger gaps fail visibly.
Application 28.28 exposes **Monthly / yearly** (`puddle.trigger.calendar-date`),
requiring private runtime `calendar: 2`. Choose months 1–12 and day 1–31; missing
dates are skipped, including February 29 in non-leap years. Impossible month/day
selections are rejected before activation. This source shares timezone/DST,
coalesce/skip/catch-up and atomic cursor admission with Calendar. Search visits
at most 109 month slots across a nine-year bound, covering the eight-year leap-day
gap at a non-leap century. No daily scan across those years or extra timer is added.
Calendar-1 graphs and retained owners remain supported; older candidates cannot
adopt calendar-2 owners. The IDE omits this new node on pre-28.28 hosts.
Optional `filetree: 1` adds owner-managed directory watches and bounded metadata
reconciliation under `triggers/filetree/`. Explicit registered worktree bindings,
relative directories, glob filters and declared output exclusions scope observation.
Regular-file net changes use durable 64-change batches; `state/filetrees.ts` retains
bounded baseline/pending snapshots and batch progress atomically with admission.
Start/Resume/armed Apply establish new baselines; paused changes do not replay.
Source/root loss, watch/scan failure and exhausted budgets stop automatic admission
with a visible gap. Cancellation fences scans, and clean owner shutdown waits for
settlement before releasing resources.
Optional `git: 1` adds worktree HEAD and ref observation under `triggers/git/`.
Shared common-directory reads/watches deduplicate linked-worktree invalidations;
HEAD retains symbolic target as well as object ID. Bounded net changes preserve
old/new OIDs, including annotated tags and force updates. Eight `git-sources`
ledger slots retain baseline/pending snapshots and atomic 64-change batch progress.
Fresh Start/Resume/armed Apply baselines exclude paused changes. Cancellation owns
Git subprocesses until close and prevents clean retirement before scan settlement.
Migration 47 supplies a bounded host session-observation feed under
`huddle/triggers/sessions/`. Database triggers atomically retain placement creation,
changed statuses and selected lifecycle audits, with exact observed worktree scope.
A persistent epoch/head/loss floor distinguishes baseline reads from expired cursors;
count/byte-bounded private pages never claim missing history was caught up. Status
observations do not establish native turn completion. Optional `sessionEvents: 1`
adds `puddle.trigger.session@1` with explicit worktree, optional selected agent or
terminal (including stopped/archived placements), event/kind/status filters and eight
retained owner source slots. Private source/page delivery rechecks authenticated
owner/project/worktree scope, participates in maintenance drain and resumes from
retained cursors after controller replacement. A page and all admitted roots commit
atomically. Start/Resume/armed Apply take a host baseline after queued control review;
paused observations are excluded. Lost acknowledgements cause cursor observation,
not blind redelivery. Stale activation/generation/cursor requests cannot poison a new
subscription; genuine gaps/resource failures stop automatic admission visibly. Host
observations can catch up only within retained feed history; this does not manufacture
transitions the daemon never recorded. Runtime protocol 1.2 now supplies a separate bounded native-turn source described
below; completion-node delivery, full per-trigger health/backlog inspection and
custom adapters remain unfinished.
