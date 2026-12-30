# Preview, resources, packaging and SSH

[Back to huddle](../README.md)

## Verified: shared huddle disclosure controls

Huddle validation notes, built-in source, prompt/binding previews, conflict-source
review, revision bindings, custom-trigger health and execution/agent history now
reuse `components/ui/disclosure.tsx`. The shared Lucide chevron replaces browser
triangle markers while keeping native keyboard and expanded-state semantics.
Existing default-open conditions and lazy preview rendering are preserved. This
changes presentation only; it adds no host request or runtime contract.

The existing headless template/preview and revision-review browser flows pass
against the UI-only preview. Web TypeScript, scoped ESLint and formatting pass.
No new tests or native windows were added for this change.

## Interactive UI-only preview

With `pnpm --filter @puddle/web dev:preview` running, open
`http://localhost:5174/test/huddle/fixture.html?preview`. This directly opens the
real workspace and Huddle IDE with the shipped Two-agent review starter, editable
script/contract files, a compact five-node layout and synthetic Coder/Reviewer
sessions. The starter's missing agent selections remain explicit settings.
`test/huddle/preview/graph.ts` only seeds in-memory fixture data; existing source
and runtime fixtures handle interactions. No daemon, agent or project script runs.

The page was opened in headless Chromium and in the local browser; the real graph,
sidebar and controls render without page errors, and Fit graph works. This is a
visual/interaction preview, not real-agent execution evidence. It is served only
by the UI-only development setup and is not a production entry point.

## Implemented: huddle-aware removal wording

The coordinated daemon-removal CLI and help now explicitly include independent
huddle triggers/scripts in retained work and runtime-stop consent. The runtime
review still reports live terminal counts, with a clarification that those counts
do not describe huddle work. This fixes presentation of the existing removal
semantics; no runtime-stop, receipt, authority or protocol behavior changes.
The existing CLI removal checks, CLI TypeScript and scoped lint/format checks pass.

Full native daemon/combined update and removal acceptance cannot use the existing
temporary-home fixture safely on this logged-in desktop: installed host service
inventory uses fixed `dev.puddle.puddled`/`dev.puddle.connector` labels in the same
`gui/<uid>` domain (Linux uses fixed user-unit names). A different `PUDDLE_HOME`
does not create a separate service-manager namespace. The successful packaged
runtime-default check instead uses unique runtime/update-worker labels and an
unsupervised disposable daemon. Do not extend it by registering or removing the
fixed host labels in this user's domain. Full host-service acceptance needs a
dedicated test user/VM/host; no native removal or user-service mutation was attempted
during this review. Reboot and real-provider evidence remain separate open gates.

## Measured: disconnected idle owner resources

On macOS 26.5.2 (25F84), arm64, Node 22.21.1, four independent owners built from
`f8797047` were armed, disconnected from their controllers and observed together
for 65.002 seconds after a five-second warmup. There was no daemon, frontend,
agent or subscription account. The existing `runtime-fixture.ts` bundled the
actual owner and workers with its sanitised environment and disposable homes;
the temporary measurement case reused `test/huddle/owner/process.test.ts` setup.
It was removed after observation; the original test file is unchanged.

| Armed graph/source | Owner CPU (ms) | Child CPU (ms) | Owner CPU (% of one core) | Final physical footprint (MiB) | Interrupt wakeups |
| --- | ---: | ---: | ---: | ---: | ---: |
| Manual, no input | 145.83 | 0 | 0.224 | 65.42 | 23 |
| One-off date, 24 hours ahead | 145.46 | 0 | 0.224 | 64.37 | 23 |
| Filetree, empty watched directory | 124.45 | 0 | 0.191 | 64.79 | 51 |
| Git, fresh empty repository on main | 167.52 | 134.08 | 0.258 | 66.15 | 77 |

Each source fed an identity HuddleNode and Result readout. Filetree and Git used
the shipped 30-second reconciliation and 250-ms debounce defaults, covering two
reconciliations during measurement. No input changed or deadline became due.
All four retained `running`/`armed` state, no live workers and no failure. Owner
state contents and modification times were unchanged. Reported disk read/write
byte deltas and package-idle wakeup deltas were zero; Git's exited-child CPU is
reported separately rather than hidden in its owner figure.

Read-only `proc_pid_rusage(RUSAGE_INFO_V4)` snapshots supplied the counters and
physical footprint. CPU fields are Mach absolute-time ticks on this host: apply
`mach_timebase_info`'s 125/3 factor to obtain nanoseconds. A separate 250-ms CPU
loop calibrated this conversion against `process_time_ns` (249.886 ms versus
251.162 ms including sampling overhead). Initial unconverted CPU estimates were
discarded. [Raw counters and sampling metadata](../2026-11-08-idle.json)
retain both endpoints and the conversion, excluding ephemeral owner identities.

This is a short, single-host baseline for small idle graphs, including runtime
housekeeping after startup. It does not establish battery drain, energy savings,
large filetrees/repositories, active-agent or custom-worker cost, daemon-connected
overhead, packaged/native-service overhead, long-term memory behaviour or Linux
performance. Those remain acceptance work. The owners exited through the existing
fixture cleanup, and no user installation or production service was changed.

## Phase-2/5 source and fixture audit

This audit distinguishes implemented seams from end-to-end native/provider proof.
The individual evidence sections below retain their original verification scope.

| Requirement | Implementation and existing evidence | Outstanding scope |
| --- | --- | --- |
| Third session kind, tray/rail creation, worktree binding and runtime gate | `documents/NewHuddleDialog.tsx`, shared placement/tab identities and normal session lifecycle policy; `huddle/authoring.browser.mjs` and `huddle/navigation.test.ts` cover creation, unsupported runtime, labels and no terminal attachment. | Packaged mixed-version admission remains a platform gate. |
| Canvas, accessible editing, settings, colours/icons and source | `canvas/`, `inspector/`, shared editor-backed graph/layout buffers; existing canvas/wire/editing/template/browser checks cover touch/keyboard/list editing, undo, source and appearance. | Native pointer/keyboard interaction remains separate. |
| Manual controls and execution inspection | `execution/` uses exact reviewed host controls; existing execution/review/retained checks cover start/run, revision, nodes, results and unknown delivery. Agent links and original trigger input were missing and are now supplied by 28.32/28.33. | Real agents, permissions/takeover and external services remain provider gates. |
| Panes, previews, transfers, project/named layouts and view restoration | Kind-aware shared/window contracts, normal transfer composition and `view/` persistence; `navigation.test.ts` covers huddle tab/pane/project content and dirty-buffer ownership, while `view.browser.mjs` exercises two panes, drag, independent camera and reload. Generic headless transfers exercise shared coordinators. | The headless `huddle-transfer` flow exercises actual renderer handoff with dirty source, captured baseline, camera and selection. Lost source/destination transfer replies, destination reload and Chromium renderer-crash recovery pass in that same flow. Native Electron interaction/crash acceptance remains pending. |
| Dirty close, external changes and missing resources | Shared Monaco source/digest/conflict machinery, `HuddleTabClose`, window recovery; `source/saves.browser.mjs` and the headless `huddle-recovery` case cover captured saves, external dependency changes, retained drafts and missing placement/project recovery. | Two headless renderer windows now exercise peer saves and external source changes during review. A real coding agent editing alongside native windows remains unverified. |
| Account-selected authoring and portable extension workflow | `authoring/` starts a normal managed session with an explicit account/worktree and bundled skill; source/runtime CLI/MCP tools and client kit include schemas, types, examples and executable fixtures. Existing authoring checks cover selection, dirty-source gating and no automatic activation. | A real selected-account agent must create/modify and validate a custom component from these shipped instructions. |

Local read-only readiness inspection found Codex 0.166.0 and Claude Code 2.1.319
on PATH; Gemini CLI and OpenCode were not found there (configured alternate paths
were not inspected). The installed `pudl --help` advertises application major 26,
so it cannot establish this branch's huddle acceptance. A subsequent read-only
connection with the built branch CLI confirmed that the running local daemon
reports application major 26, rejected against client major 28 before context
reads. Live huddle acceptance needs a separately prepared supporting host; the
existing host was not upgraded or restarted. No agent was started or account
credential copied during these inspections.

## Verified: packaged runtime-default update with an armed huddle

On macOS arm64, `pnpm build`, the host archive and standalone CLI archive builds
pass at source commit `6aeb846f`. The host archive advertises application 28.33,
runtime 1.2 and the current huddle capabilities. Its packaged puddlang and captured
HuddleNode worker smoke checks pass, including a declared helper import and Zod.
The existing standalone CLI distribution check passes installation, pinned/latest
upgrade, failed-upgrade preservation and removal without system Node/npm.

The built process integration suite passes 24 enabled checks. Its separately
opted-in `e2e/runtime-update.test.ts` now also creates a real huddle through normal
host authority and HTTP in a disposable repository, using the shipped **Manual
flow** starter. The captured Transform script completes a manual execution before
and after the native runtime-default update. Both runs retain the same runtime,
incarnation and activation target, and history contains the exact supplied values.
The updater selects a new immutable runtime generation while preserving the daemon
selection/PID and the existing huddle owner. No agent account or external service
is used. Clean Stop is confirmed, and the uniquely identified fixture runtime and
update-worker launchd registrations are absent before removing the temporary home.
Failed huddle cleanup retains that home for inspection.

The focused packaged run and scoped lint/formatting pass. Reproduce after building
the host archive:

```sh
PUDDLE_TEST_RUNTIME_ARCHIVE="$PWD/dist-release/puddled-v0.5.0-darwin-arm64.tar.gz" \
PUDDLE_TEST_RUNTIME_SUPERVISOR=1 \
pnpm --filter @puddle-code/cli exec vitest run --config vitest.e2e.config.ts \
  e2e/runtime-update.test.ts --maxWorkers=1
```

This establishes same-version runtime-default reselection with a live huddle and
real packaged workers. It does not establish daemon/combined replacement during
an active invocation, old-version coexistence, removal with live owners, SSH,
reboot, real-agent feedback or resource/battery behaviour. Those remain explicit
platform/provider gates. Existing user installations were not changed.

## Verified: packaged huddle across an SSH disconnect

The packaged runtime-update check also passes with `PUDDLE_TEST_HUDDLE_SSH=1`
added to the command above. It reuses the existing loopback OpenSSH fixture,
with temporary keys, isolated client configuration and a disposable host home.
The shared fixture's three existing SSH control checks also pass.

An independent interval-to-Transform-to-Result branch runs alongside Manual flow.
The check submits a manual execution through an authenticated SSH forward, closes
the authority channel, forward and actual SSH control master, and observes a new
completed timer execution accepted after disconnection. That observation is a
read-only host request; admission and script execution belong to the huddle owner.
A fresh SSH connection sees the same runtime/incarnation/activation target, one
completed record for the original manual submission, and the exact retained timer
execution and its original interval-trigger input. No execution is resubmitted.

The packaged check, scoped TypeScript/lint/format checks pass. This establishes
deliberate client disconnect/reconnect with real OpenSSH and packaged workers on
one macOS host. It does not establish an unplanned network failure, remote-host
logout/supervision, reboot or real-provider continuity. No production code or user
installation changed; fixture services are cleaned up by the existing native check.

## Verified: huddle renderer transfer and concurrent source edits

The existing headless desktop-window acceptance runner now includes
`huddle-transfer`. It runs the real renderer and desktop transfer coordinator
against a shared in-memory huddle source; no daemon, runtime, account or native
Electron window is started. The source fixture reuses the captured-source digest
and conditional-save fixture already used by huddle editor acceptance.

The flow detaches a huddle from the host window through **Open session in window**,
checks removal of the outgoing view and preservation of unsaved manifest text,
captured baseline, 125% zoom and selected node. Transferring does not save source.
A second renderer saves a different manifest; the transferred draft must compare
before replacing it. A subsequent external source edit invalidates the reviewed
**Keep mine** action, preserving that newer edit until another comparison. No
Start, Run, Apply, Rearm, Stop or Resume request is issued.

The same flow now loses both the source's commit reply and destination's accept
reply after the real coordinator durably commits the huddle transfer. Both
renderers observe the committed result. Exactly one preparation, acceptance and
commit are dispatched; no replacement move is created. Reloading the committed
destination before saving restores the dirty manifest, zoom and selected node,
and the subsequent peer/external conflicts still require fresh review. The
fixture faults only the identified huddle transfer, leaving the preceding
ordinary-file transfer unchanged.

The same flow also changes the recovered draft and view again, waits for ordinary
background persistence, then deliberately crashes that Chromium renderer with
`Page.crash`. Its crash handler invokes the same command, effect, drag and transfer
disconnection boundaries as the desktop shell's `render-process-gone` handler.
There is no pagehide, graceful close or checkpoint before the crash; the retained
working-set revision/content stays unchanged across process loss. A fresh renderer
under the same window identity restores the newer unsaved text, 100% zoom and Run
node selection, registers a newer renderer generation, and completes the existing
peer/external conflict checks. The host source remains unsaved until explicit review.

The crash event is the evidence of process loss, not an acknowledgement from the
dead renderer. Playwright permanently marks that Page crashed, so the fixture
closes its dead page and reuses the persisted window identity with a fresh page;
it does not claim Electron's native reload/OS lifecycle was exercised. The same
`huddle-transfer` case passes with this extension, and scoped lint/format checks
pass. No production code or new test case was added.

The fixture installs its shared transport before initial profile/session queries,
retains profile and browser credential values across the fixture-only transport
scope change, and returns the placement through both catalogue and single-session
reads. Production transport and lifecycle code are unchanged. The ordinary file
handoff/reload still runs before the huddle flow. This proves headless renderer
handoff, lost-reply observation, destination reload, headless Chromium renderer
crash recovery and source conflicts, not real-provider authoring or native Electron
window gestures/crash handling.

The `huddle-transfer` and existing `file-menu` headless cases pass on macOS arm64.
Web type checking, scoped lint/formatting and `git diff --check` also pass. The
subsequent lost-reply/reload extension passes the same `huddle-transfer` case and
scoped lint/formatting checks; no application or protocol code changed.

Run against a UI-only preview with:
`PREVIEW_URL=http://127.0.0.1:5199/ pnpm --filter @puddle/web test:windows:headless huddle-transfer`.
