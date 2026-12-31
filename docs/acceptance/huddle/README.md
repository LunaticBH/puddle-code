# Huddle acceptance

See the [usage guide](../../guides/huddle/README.md) and [original design](../../history/huddle/README.md). The records below are dated evidence. Later checks supersede earlier lists of missing features.

## Current implementation audit

This is a working checklist against roadmap §§4, 8–11, not a completion claim.
The implementation evidence below records individual checks; it does not replace
the roadmap's real-provider and packaged-platform exit requirements.

| Area | Current evidence | Remaining work |
| --- | --- | --- |
| Node binding preview | `web/features/huddle/inspector/BindingPreview.tsx` shares `resolveHuddleParameters`; exact captured runtime resources remain in `execution/review/RevisionDetails.tsx`. Existing template browser check verifies local resolution and sample isolation. | Implemented for draft parameter resolution; host resource admission remains part of Start/Apply. |
| Built-in source and local copies | `inspector/BuiltinSource.tsx` exposes source/copy through the template installer; shared `huddle/components/host.ts` preserves host observation while ordinary HuddleNode workers adapt events. | Implemented with runtime capability gating; real-provider and platform acceptance remains open as described below. |
| Trigger admission policies | `runtime/huddle/state/executions.ts` applies graph defaults/per-trigger overrides in the durable admission transaction; `inspector/settings/` exposes policies and limits. | Implemented with retained dispositions, capability gates and focused ledger/editor checks; native platform acceptance remains separate. Timer missed-occurrence coalescing is a different policy. |
| Calendar recurrence | `runtime/huddle/triggers/calendar/` implements daily/selected-weekday and monthly/yearly schedules, timezone handling and skipped missing dates. | Implementation now includes the broader recurrence; native sleep/reboot acceptance remains open. |
| Module and fixture validation | Application 28.31 adds static module/wrapper/captured-import checking and JSON contract samples through IDE/CLI/MCP. The client kit also supplies a standalone executable component runner using real wrappers and fake I/O. | Provider-authored component acceptance remains; static samples do not execute scripts, and executable fixtures do not establish live provider/runtime behavior. |
| Session/IDE/window integration | The phase-2/5 source/fixture audit below maps the existing seams and exposed two history gaps, now implemented in 28.32–28.33. | Headless huddle transfer, Chromium renderer-crash recovery and peer/external source conflict checks pass as recorded below. Real-agent edits and native Electron interaction/crash acceptance remain. |
| Provider/runtime/platform acceptance | Independent-owner, operation, trigger, feedback and recovery checks are recorded below, including isolated macOS crash recovery, a packaged runtime-default update retaining an armed huddle, and loopback SSH disconnect/reconnect with autonomous timer execution. | Complete real coder/reviewer and native-feedback checks in same/distinct worktrees, provider authoring, remote-host/network-loss acceptance, packaged update/removal and mixed-version continuity, reboot, and resource/battery measurements. Do not substitute fixture results for these exit gates. |

## Evidence by topic

- [Interface refinements](authoring/interface.md)
- [Preview, resources, packaging and SSH](operations/verification.md)
- [Trigger inputs, session links, components and schedules](authoring/components.md)
- [Bindings, starters, copies and flow nodes](authoring/authoring.md)
- [Owner recovery, integrations and delivery](operations/recovery.md)
- [Backlog, reboot and agent lifecycle](execution/lifecycle.md)
- [Activation history, source drafts and view state](operations/history.md)
- [Schemas, revision inspection, CLI, MCP and assisted editing](authoring/tools.md)
- [Retained inputs, agent feedback and cleanup](execution/feedback.md)
- [Spawn admission, transport and dispatch](execution/spawn.md)
- [Triggers and readout delivery](authoring/readouts.md)
- [Completion subscriptions and native turn capture](execution/completion.md)
- [Session, Git and file observations](execution/sources.md)
- [Calendar, intervals and canvas editing](authoring/canvas.md)
- [Agent dispatch, mailbox and execution controls](execution/commands.md)
- [Graph drafts, saves and inactive authoring](authoring/editing.md)
- [Host lifecycle, updates and removal](operations/host.md)
- [Ledger, graph workers, scheduling and ownership](execution/execution.md)
- [Bounds and automated evidence](operations/limits.md)

## Remaining implementation and acceptance

Use the current implementation audit above and the individual
evidence records above. Historical increment descriptions record their status at
the time; later entries implement recovery, resource admission/accounting, lifecycle
nodes, trigger health/backlog, integration secrets, readout observation and authoring
workflows. Do not treat those earlier next-step lists as current missing features.

The remaining work is real-provider authoring and coder/reviewer/native-feedback
acceptance in same and distinct worktrees, native Electron crash/window interaction,
and broader platform verification: remote-host/network-loss continuity, daemon/combined
updates, removal with live owners and mixed runtime versions, reboot and resource/battery
behaviour beyond the small disconnected idle baseline above. Packaged runtime-default
reselection and loopback SSH disconnect/reconnect now have the bounded evidence
recorded near the top; they do not close the broader platform gates.
Keep provider/platform acceptance pending until corresponding native evidence
exists; retain the provider baselines in `docs/acceptance/workspace/puddlang.md`. Isolated owner/crash/trigger/delivery checks establish only their
recorded scope; they do not establish every native platform or external service.
Maintain the roadmap's complete acceptance list and fix implementation gaps revealed
by these checks before claiming completion.
