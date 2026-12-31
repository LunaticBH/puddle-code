# Calendar, intervals and canvas editing

[Back to huddle](../README.md)

## Implemented: calendar and one-off date triggers

`puddle.trigger.calendar@1` exposes `timeZone` (named IANA zone, default UTC),
`time` (24-hour HH:mm, default 09:00), unique ISO `weekdays` (1–7, default every
day), `missed` and `maxCatchUp`. Calendar has the same coalesce/skip/bounded
catch-up policy and event payload as Interval. Counts cover actual scheduled
instants, excluding nonexistent civil times. The initial recurrence surface is
daily or selected weekdays, not arbitrary cron/monthly/yearly rules.

`puddle.trigger.date@1` takes required ISO `at` with seconds, optional milliseconds
and an explicit Z/offset, on or after the Unix epoch. `past` defaults to `fire`;
`skip` records a consumed skip if the date is already past when armed. A date
that was future when armed still fires after a delayed wake. Its event uses the
same four fields, with occurrences 1 and skipped 0. Node settings and the execution
review explain activation behaviour. Creating/editing/saving never arms a trigger.

Civil-time logic lives under `daemon/runtime/huddle/triggers/calendar/` using
`@js-temporal/polyfill@0.5.1`, a daemon-only dependency. It picks the earlier
ambiguous instant and compares the resulting local time to the requested time;
nonexistent times are skipped rather than shifted. This follows the
[Temporal disambiguation contract](https://tc39.es/proposal-temporal/docs/zoneddatetime.html#static-methods).
Timezone conversion uses the pinned Node runtime's timezone database, not the
renderer or the host's default timezone. Settings are validated before activation,
including independent-owner requests. Existing active captured code is unaffected
by source edits until Apply.

`state/schedules.ts` retains one bounded `schedules/current` record under ledger
format 1: exact activation/generation, calendar `through` instant, or date
pending/admitted/skipped disposition. Source identity plus activation/scheduled
instant deduplicates events. Admission, inbox/execution/source cursor and schedule
progress commit together. Queue refusal preserves both durable progress and the
prepared plan. Reopen retains consumption. Calendar Resume excludes paused time
without moving an already-consumed instant backwards. Date Resume retains admitted
or skipped disposition. **Apply, including unchanged source, or Start after Stop
creates a new activation and may fire a past date again.** Stopped-owner recovery
and reboot are not inferred from ledger persistence.

One owner timer serves intervals and up to 32 calendar/date nodes. Calendar owners
reserve 1 MiB from the common allowance for bounded plans; interval-only owners
retain their 64 KiB reservation. Deadlines cache by consumed progress, so interval
wake-ups do not repeatedly convert future calendar dates. Each source plan has at
most 64 events; each wake admits at most 64 total. There is no timer after the last
one-off is consumed. Long future deadlines are rechecked at most once per day.
Calendar lookback is limited to 366 elapsed days, with a bounded civil-date scan;
a larger observation gap reports a fault without advancing progress. Inspect
accepted work, then explicitly Stop/Start to schedule from now. Missing source,
resource exhaustion and persistence failure retain the existing visible-fault path.

Optional **`calendar: 1`** gates launch/Apply and independent owner admission.
Existing owners without calendar support remain supported. Older candidate daemons
cannot adopt calendar-capable owners. No public protocol, ordinary runtime, ledger
SQLite version, application migration or desktop persistence change is needed.

Verification: deterministic tests cover New York spring/fall DST,
Lord Howe's half-hour shift, Apia's skipped date, local weekdays, bounded catch-up,
coalesced counts, rollback and excessive gaps. Ledger tests cover reopen/Resume,
past-date dispositions, real queue refusal, stale plans and validation before
activation. An isolated owner fires and completes a date without a controller,
then preserves it through reconnect/Resume. Headless authoring tests verify calendar
and date settings, saved source and absence of execution requests; light/dark
screenshots were visually reviewed after shared theme transitions settled.
The final huddle, shared installation and host-update regression suite passed
**631 tests in 98 files**, with **4 tests skipped in 2 files**. Public API tests
refuse an unsupported date runtime before launch intent and verify schedule
replacement on Apply. A deterministic owner-timer test admits once across a
repeated hour. Existing execution-review and interval browser checks pass.
Shared/daemon/CLI TypeScript builds, web typechecking, repository ESLint/Prettier,
70 contrast pairs in each theme, semantic-colour checks and `git diff --check` pass.
Native sleep, supervisor/SSH continuity, owner-crash/reboot recovery, real-provider
completion and full packaged release acceptance remain open.

## Implemented: independent interval triggers

The `puddle.trigger.interval@1` built-in exposes `intervalMs` (1,000–86,400,000),
`missed` (`coalesce`, `skip`, `catch-up`) and `maxCatchUp` (1–64). Defaults are one
minute, coalesce and ten catch-up events. Editor duration fields are numeric and
schema enums are selectors. Creating/editing/saving this node never arms it;
the execution review explains automatic activation.

`runtime/huddle/triggers/` validates captured built-ins, resolves interval settings
and runs one deadline timer per owner, with at most 32 interval nodes and 64
admissions per wake-up. It reserves 64 KiB from the common host memory allowance
and releases it when disarmed. No renderer or controller timer is involved. The
next wake-up is the nearest occurrence (capped at one day), not idle polling.
Schedule calculation uses UTC instants; clock rollback never repeats an ordinal.
Clock jumps are reconciled at the next wake-up. Calendar/timezone/DST schedules
and one-off dates are described in the newer implementation section above.

`state/intervals.ts` stores one bounded `intervals/current` record in ledger
format 1. Activation/generation, anchor and last admitted ordinal are retained.
One transaction commits event inbox, execution, source cursor and timer progress;
queue/storage/daily-budget failures roll back progress. Event ids include the
activation, generation and ordinal. Coalesce emits the newest due ordinal with
its covered count. Skip emits that newest occurrence and reports older skipped
ones. Catch-up delivers the most recent bounded set in order, reporting skipped
older occurrences in the first event. Event data includes UTC `scheduledAt` and
`firstScheduledAt`, plus `occurrences` and `skipped`.

Start/Resume and armed Apply initialise a fresh anchor. Interrupt/Stop disarm
before waiting on workers; old callbacks cannot admit against a new generation.
Paused/stopped periods are not caught up. A missing canonical definition location
or failed admission stops timers and reports owner failure; accepted work remains
recorded. Inspection and Stop remain available. Recovery is explicit Stop/Start,
not automatic replay. File/source presence checking is shared with host admission.

Launch, Apply and the owner independently require optional **`timers: 1`** for
interval graphs. New runtimes still support owners without that capability;
older daemon candidates cannot adopt timer-capable owners. Passive release and
adoption metadata carry the requirement. No REST/WS shape, application version,
ordinary runtime contract, SQLite schema version or desktop format changes.

Verification: deterministic tests cover policies, rollback, retained
progress after ledger reopen, interrupt/rearm, one deadline timer, memory refusal,
source failure and capability skew. Isolated owner processes admit and complete
interval events with no controller, reconnect under a replacement, interrupt,
rearm and stop. The public API test refuses an unsupported selected runtime before
launch intent and verifies automatic execution plus replacing the schedule on
Apply. Headless UI tests cover interval creation, defaults/settings/save without
arming and existing execution controls; agent-template settings also pass. Light
and dark interval settings screenshots were visually reviewed. The broader huddle,
shared installation and host-update suite passed **611 tests in 95 files**, with
**4 tests skipped in 2 files**. After final failure/shutdown refinements, all
**24 owner/API/timer tests in 3 files** passed; the focused policy/timer suite also
passed its 10 checks. Shared/daemon/web/CLI TypeScript builds, repository ESLint,
Prettier, token checks and `git diff --check` pass. These checks do not prove native
supervision, host sleep/reboot, owner-crash recovery or real-provider completion.

## Implemented: direct canvas connections

`canvas/connections/` owns transient output-to-input gestures and selectable wire
rendering; `canvas/NodeIsland.tsx` separates movable headers from labelled socket
buttons. Mouse and touch drags preview a wire without changing source. Releasing
on an input adds one manifest edit. Clicking an output and then an input, or using
Tab/Enter, provides the same connection path. Escape, pointer cancellation, lost
capture and an off-socket drop cancel. A changed manifest model invalidates an
in-progress gesture before commit. Failed edits cannot report successful connection.
Sockets highlight admissible targets and report rejection text through a live region.

`documents/graph-connections.ts` is shared with the selector inspector. It rejects
missing endpoints, duplicate routes and definitely incompatible types. Unknown
schema relationships retain runtime validation. Cycles and ambiguous joins remain
editable drafts with existing validation diagnostics; the inspector can configure
bounded feedback, and execution still requires a valid saved graph. Selecting a
wire exposes Disconnect selected; a focused wire accepts Delete/Backspace. These
changes use existing manifest Undo/Redo, drafts, save/conflict handling and never
execute nodes. No application/runtime protocol or storage format changes are made.

Verification: the dedicated headless wire check covers mouse/touch/keyboard creation,
zoom, duplicate rejection, Escape, touch cancellation, off-socket drop, concurrent
source edits, undo/redo, wire selection/removal and saved round-trip without execution.
Existing canvas movement/conflict and graph/source editing browser checks pass.
Unit coverage includes missing endpoints, duplicate and incompatible routes, unknown
runtime-validated schemas and drafting a feedback cycle without bypassing validation.
The focused web/shared huddle suite passes **39 tests in 11 files**. Web TypeScript,
repository ESLint/Prettier, token contrast checks and `git diff --check` pass. Light
and dark canvas screenshots were visually inspected; the authoring browser check
also covers collapsed/narrow presentations. The agent-template browser regression
passes, including unresolved component labels, resource/prompt settings, bounded
feedback and script navigation. These five browser checks use isolated fixtures;
they do not establish native-provider or supervisor acceptance.

## Implemented: movable nodes and shared layout drafts

The canvas supports primary-pointer and touch dragging, keyboard arrows (10 units,
50 with Shift), X/Y position fields, background panning, zoom and fit graph/selection.
Pointer previews stay local until release; one finished drag adds one layout undo
step. Escape, pointer cancellation and lost capture discard the preview. A gesture
checks the layout model version before commit and cannot replace a concurrent source
edit. Negative coordinates and schema bounds remain supported. Position edits retain
all current node positions and discard orphan positions; graph/node execution is
unchanged.

`documents/use-source-buffer.ts` shares ordinary editor state for `huddle.json` and
`layout.json`. Graph Undo/Redo and layout Undo move/Redo move are separate histories;
Cmd/Ctrl-Z on a focused node uses layout history. Save and the huddle save shortcut
save both documents through their individual file guards. A partial save can leave
one file saved and the other conflicted; there is no multi-file transaction claim.
Open layout uses the same Monaco model. Dirty markers, refcounts, duplicate-view
close review, browser recovery drafts, desktop capture/transfer/arrangement helpers
and archive source retention now include both files. Unsaved layout content with an
absent-file baseline remains a normal transferable draft.

An absent optional layout is represented as clean default text only after a valid
sibling definition is read. Opening does not write source or create an owner.
Application **28.4** reserves `expected_mtime_ms: -1` on worktree-file PUT for
exclusive creation. Existing files and symlinks return `409 stale_file` without
replacement. Client creation requires advertised 28.4 support; ordinary saves keep
their existing mtime guards. Layout movement is gated on that host floor. Runtime
contracts, database schema and private desktop content format are unchanged.

The canvas conflict check exposed a shared Monaco issue when adopting a shorter
disk document while old diff gutter ranges remained mounted. ConflictView now
detaches its models before Take disk replacement while keeping the widget alive.
A failed read restores the comparison without replacing its context services.
It keeps the shared draft/model and normal conditional reconciliation path.

Verification: **562 tests passed in 77 files** across shared huddle/window contracts,
worktree-file routes, web editor/workspace/window helpers and huddle navigation.
Tests include competing absent-file creators, existing-file/symlink preservation,
two-document transfer/capture and last-holder accounting. The headless canvas check
covers zoom-aware mouse dragging, real browser touch events, keyboard movement,
undo/redo, Escape, a concurrent source edit during a drag, panning, fit controls,
guarded creation, save conflict, failed Take disk read and successful retry, and
duplicate layout-source close review. It also verifies older-host gating and makes
no execution request. All five huddle browser scripts (authoring, editing, templates,
execution and canvas) and ordinary duplicate-file close checks pass. Three headless
window regressions pass: pane return, file menus and project layouts. Shared, daemon,
web and CLI TypeScript builds, repository ESLint/Prettier, token contrast checks and
`git diff --check` pass. Light and dark canvas screenshots were visually reviewed.

Retained camera/selection and viewport culling/large-graph measurement are now
implemented as described above. Unified graph/layout undo and full native window gestures remain unfinished. These
checks use the UI-only preview and isolated file-route fixtures, not native desktop
input or production agents.

## Implemented: editable agent templates and feedback settings

Application **28.3** adds strict local/SSH template publication under
`POST /api/huddle/:profile/definitions/:id/components`. Source assets live in
`shared/huddle/templates/`; `daemon/huddle/templates/` publishes `node.json`,
`run.ts` and `prompt.ts` under the chosen `nodes/<component>/`. Existing project,
worktree, request authority and storage admission apply. Publication checks ordinary
directories and files, uses exclusive writes, retains identical files and refuses
different user source. Partial identical publication may be completed by an explicit
same-key request. It does not change the graph, create an owner or send a prompt.
Lost replies and graph insertion failures can leave unreferenced source; the UI
does not retry automatically or delete these files on graph Undo.

The IDE adds Prompt agent and Review agent templates as local graph nodes, with
explicit prompt defaults. Saved local contracts resolve through ordinary worktree
file queries even before graph save, and invalid settled reads do not reuse stale
captured contracts. Worktree/session selectors use existing project resource queries;
variable bindings remain available. Literal worktrees filter agent choices, while
activation still validates exact live ownership. Prompt fields accept multiline text
and `{{input}}` / `{{input.field}}` substitution with own-property lookup; missing
fields and UTF-8 expansions above 128 KiB fail before agent dispatch. Prompt agent
returns text, Review agent returns
strict `{complete: boolean, feedback: string}`. Both emit an optional `turn` event
after the ask completes, separately from their returned `completed` output.

Connection settings expose declared boolean output fields, expected boolean value
and finite round limit for feedback edges. The default is five rounds, continuing
while the first selected boolean field is false. Limits are failures on exhaustion,
not implicit approval. These nodes use existing operation-capability-2 attach/ask;
runtime contracts, ledger format and database schema are unchanged. Spawn/resume,
account selection for launching new agents, external triggers and native-provider
acceptance remain pending. See the [usage guide](../../../guides/huddle/README.md).

Verification in this increment includes service/HTTP checks for scope, revocation,
symlink escape refusal, strict inputs, identical publication, edited-file preservation
and inactive authoring. A real isolated owner/worker test runs both shipped templates
against two separate test-adapter agent owners: each takes two turns, exact reply
content feeds the next prompt, four test-adapter turn results are consumed once, and the
root completes when the second review approves. This establishes the full runtime
path with a fake provider, not acceptance against a live external provider.
Headless browser checks create both templates, select distinct sessions, edit the
prompt, connect feedback, save the graph and open generated source in Monaco without
any execution request. Additional browser checks verify visible effective prompt
defaults after Clear, saved invalid contracts becoming unresolved, normalized source
paths in Monaco and hiding templates on application-28.2 hosts.

The final shared/huddle, daemon huddle/puddlang/programme-turn and web huddle suite
passed **328 tests in 53 files**. The template, existing editing and existing
execution-control headless browser scripts passed against the UI-only preview.
Shared/daemon/web/CLI TypeScript builds, repository ESLint/Prettier, semantic-colour
checks and `git diff --check` passed. No production daemon, external provider,
native interactive window or installed service was used for these checks.
