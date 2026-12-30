# Huddle · IDE controls, nodes, feedback and schedules

[Back to CLAUDE](../../../CLAUDE.md)

The huddle IDE uses `huddle/controls/` for shared tray actions, overlaid panels,
dropdowns and icon choices; `inspector/catalogue/` owns grouped node presentation, and `appearance/` owns the
63-icon node palette. Catalogue additions persist their group colour/icon; preserve
legacy saved icons without adding them to the picker.
Keep only one editing panel open, preserve source conflict recovery, and retain
standard reduced-motion-aware surface/tray styling. Canvas gestures live beside
node drag/wiring; shared pan/zoom arbitration for huddle and PDF lives in
`web/lib/input/zoom-intent.ts`. Suppress pan while modified zoom/pinch is active.
Application 28.34 adds display-only node `labels` in layout.json, gated on the host
feature and saved through the existing layout model. Never rename runtime node ids
or component contracts to change a display name.
Application 28.26 adds inactive duplication in `huddle/definitions/duplicate.ts`,
through the existing profile/worktree service and repository mutex. Copy reviewed
saved source only, including bounded text docs/fixtures and unreferenced components;
reject links/unstable captures. Allocate an exclusive fresh random-id directory,
rewrite only manifest id/name, then create a stopped placement. Preserve original
owners and literal resource bindings. Do not copy private runtime state or secret
grants. Gate UI/CLI/MCP on 28.26; never retry an uncertain copy. Partial files remain
for discovery/inspection if placement or publication fails.
Application 28.25 adds editable flow nodes in `shared/huddle/templates/flow/`.
Use the existing installer/catalogue, generated settings and captured script worker.
Keep authoring-kit source identical. Condition sends one optional completion output
and fails on missing fields; Merge (`any`) forwards each arrival; Join (`all`) never
combines separate activations. Format text shares agent prompt interpolation and
limits. No new scheduler, owner capability or provider operations are needed.
Application 28.22 adds Write report through the shared node-template catalogue;
keep editable file readouts under `shared/huddle/templates/readouts/` and reuse
existing template installation, worktree binding and durable readout observation.
Publish bounded complete files without replacing an existing path. Preserve unknown
outcomes after publication uncertainty; matching-content observation proves desired
state, not writer identity. Document explicit Filetree output exclusions. Keep kit
assets identical to the installed template; Node-based examples need Node typings.
Application 28.21 adds explicit retained readout observation under
`huddle/execution/readouts/`. Require exact launch/placement, clean stopped-owner
state, consumed launch and runtime retirement/revision/ledger claims. Reuse the
captured observation contract and worker; never start an owner or scheduler, admit
agent operations, or redeliver. Keep one bounded worker and hold claims/memory until
positive exit. Participate in maintenance/shutdown draining. Retain receipts in the
original ledger; lost replies are inspection-only. Interrupted owners need recovery
first; connection failure is never shutdown evidence.
Application 28.20 and optional `nativeFeedback: 1` add native-confirmed asks,
requiring operations-2 and both completion capabilities. A script's `nativeCompletion`
metadata names a string parameter selecting its completion source. Reuse the ordinary
ask mailbox/host dispatcher and native source; never add a second status detector.
`operations/native-feedback.ts` reserves private evidence with operation intent and
commits terminal native identity/reply digest with cursor progress. Both receipt/event
orders require exact origin, source, turn and reply before one worker continuation.
Keep the same execution/feedback budgets; automated events never become fresh roots.
Source replacement, gaps and interruption reject native waits without resending.
Standalone puddlang rejects askNative; older graphs and runtimes keep ordinary asks.
Optional `git: 1` adds owner-local ref/HEAD observation under `triggers/git/`.
Group refs and metadata watches by canonical common directory; retain distinct
worktree HEAD targets and OIDs. `state/git.ts` uses bounded `git-sources` slots
and atomic event/cursor/batch progress. Baselines change only after final admission;
Start/Resume/armed Apply establish fresh observations. Watch notifications invalidate
snapshots, never prove commits. Strip inherited Git placement overrides, bound
commands/output/scans, and retain child ownership through close after cancellation.
No timeout or abort callback alone proves termination. Keep old owner support and
require the capability before launch/Apply. Native/reboot acceptance remains open.
Optional `calendar: 1` adds one-off dates and daily/weekday timezone schedules.
Keep civil-time conversion under `triggers/calendar/` with daemon-only Temporal;
never use the renderer's timezone or hand-roll DST offsets. Skip missing local
times and select the earlier overlap. `state/schedules.ts` commits admitted instants
and one-off dispositions atomically with events. Preserve consumed dates across
Resume; only a new activation resets them. Calendar Resume skips paused time and
cannot move its cursor backwards. Bound lookback to 366 days, plans to 64 events
per source and 32 calendar/date sources; share the single timer and 64-admission
wake limit with intervals. Reserve calendar plan memory, release after the last
one-off, and cache deadlines between progress changes. Validate named zones and
exact date offsets before activation. Keep old owner capabilities supported and
require the new capability before launch/Apply. Native reboot acceptance remains open.
Application 28.28 and `calendar: 2` add `puddle.trigger.calendar-date` for
monthly/yearly recurrence. Keep calendar-1 components unchanged and adopt old
calendar-1 owners. Reject calendar-2 owners on older candidates. Selected months
and a day-of-month skip missing dates; reject selections that can never occur.
The monthly search visits at most 109 month slots, with a nine-year observation
bound to cover leap days across non-leap centuries. Reuse the same civil-time,
ledger, missed-occurrence and timer machinery; never scan each day of a multiyear
gap or create another timer. Daily/weekday schedules retain their 366-day bound.
