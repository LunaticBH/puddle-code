# Host updates, catalogue and frontend authority

[Back to persistent runtimes](README.md)

Release catalogue fixtures cover one lazy check across concurrent windows, the
30-minute cadence across daemon replacement, timestamped last-known results after
network failure, repository changes, unsupported host assets, bounded metadata,
shutdown and failed cache writes. Runtime presentation reuses committed records and
existing connections, groups running/starting/unavailable builds and marks truncation
or failed reads. A real isolated empty daemon and private client exercise optional
catalogue replies and cache reuse after restart, with mocked HTTP and no agent or
service launch. Gateway tests retain target-host source selection despite a different
client repository. Actual WS scope tests exclude profile viewers from host invalidations.
These are discovery checks, not packaged update/provider acceptance or a finished UI.
Selected catalogue, frontend, coordinator, maintenance, scope and desktop/CLI release
tests passed, along with source/strict changed-test typechecks, lint and formatting.
CLI/desktop builds passed. A temporary 0.4.0 host package built from the actual release
script passed its passive daemon/runtime/connector and puddlang smoke checks, carried
application 25.14, runtime 1.0 and remote 4, and embedded the configured repository.
It used cached Node and a sanitised temporary home; no installed service or agent was
started. Actual upgrade continuity still requires the full acceptance matrix.

Frontend update fixtures use actual isolated HTTP gateways, private host-control
channels, leases, SQLite coordination and the shared staging orchestration. They
check local/SSH targets, exact Origin/browser authentication, bounded commands,
separate preparation and activation, interruption consent, stale reviews, compatible
release skew and older capability detection. Browser logout or parent connection
loss during final inspection closes only the pending action's lease and prevents
dispatch. Status remains available during a mutation; a lost apply response is
followed by observation without a second dispatch. Stage delivery and supervisor
activation outcomes are simulated, so these checks do not prove packaged upgrades.
Status requests use short-lived channels, with a separate concurrency bound, so
polling cannot exhaust the long-lived frontend channel's request-id history.
The Settings UI, release offers and offline frontend recovery remain unfinished.
The gateway/update/connection regression run passed 132 tests in 15 files; after
adding status-channel isolation, concurrency and approval checks, the focused gateway
run passed 20 tests in two files. Source and strict changed-test typechecks, lint,
formatting and CLI/desktop builds passed.

Selected-start fixtures cover systemd and unloaded launchd services, unchanged
configuration/controller records, selected executable validation, controller/update/
installer exclusion and lost replies. An undispatched preparation survives startup;
dispatched incomplete updates and missing completed-worker lifetime evidence block it.
CLI local/SSH fixtures obtain actual private authority on a different compatible
release, avoid reinstalling after refused/uncertain startup, and restore the selected
coordinator before an explicit stopped-host upgrade. A bundled pinned updater uses
a scripted systemd command in an isolated home to check the real executable entry,
refusals and SIGHUP cleanup; the scripted command starts no daemon or service.
The ExecStart property shape was checked against
[systemd v254's property printer](https://github.com/systemd/systemd/blob/v254/src/systemctl/systemctl-show.c),
but actual Linux service parsing/startup still needs platform acceptance. Also verify
packaged loaded-idle launchd recovery, actual systemd start limits and Linux installer crash recovery
before release. None of these fixtures proves real-provider continuity through startup.
The final startup, shared supervision and CLI upgrade regression run passed 67 tests
in nine files. Source and strict changed-test typechecks, lint, formatting and both
CLI/desktop builds passed.

Start-limit fixtures now exercise failed and inactive exact systemd units through the
shared stopped-service inspector. They reject duplicate/missing properties, live PIDs,
pending reloads and changed results; reset only `start-limit-hit`, and refuse start
after lost reset replies or changed service definitions. Accepted recovery tests verify
durable start intent and controller exclusion during reset, a fresh schema check after
reset and no replay of consumed attempts. These scripted supervisor responses establish
command ordering and admission behaviour, not actual Linux service acceptance.
The supervision/recovery/worker regression run passed 186 tests in 26 files, with
three native supervisor tests skipped. Source and strict changed-test typechecks,
lint, formatting and the CLI build passed.

The latest CLI host-upgrade fixtures exercise both runtime and daemon commands
through shared staging/application code and actual isolated private control. Daemon
cases cover local/SSH transport, exact notebook interruption counts, missing/declined
consent, changed impact or authority during approval and lost activation replies.
Routing tests refuse legacy fallback after coordinator/inspection failure or offline
modern metadata, retaining the legacy transition path. The focused upgrade/launcher
run passed 57 tests in five files. Supervisor actions and activation completion are
simulated; this does not prove packaged upgrades preserve real provider processes.

Built local/SSH recovery-helper tests exercise `--continue` without a daemon,
record acceptance before a lost dispatcher reply, deduplicate an identical request
and reject unverified stages, old metadata and unpinned executables. Separate helper
actions reject verification/cancellation/inspection where continuation is required.
Private-control recovery tests check authority loss and bounded, explicitly requested
attempt metadata; CLI tests prevent offline fallback after an uncertain online action.
The built helper suites passed ten tests. These fixtures use deterministic dispatchers
or simulated supervisors; packaged forward recovery remains a separate release gate.

The following entries record earlier foundation milestones and their limits at that time.

`updates/worker/lifetime.test.ts` records an actual isolated process group, then
exits its leader while a child remains alive: recovery refuses until that child
exits too. Tests also reject missing/mismatched lifetime records, non-leading workers,
permission errors and reused groups. Worker composition refuses activation after
lifetime-record failure. Recovery tests retain dispatch/execution exclusion and
recheck authority before completion; coordinator maintenance stays held without
ended-group evidence. CLI tests send explicit recovery through local/SSH private
control fixtures, prove no second dispatch, and refuse older hosts. They use
metadata-only releases and simulated supervisor evidence; actual packaged upgrades,
forward recovery and daemon-offline recovery still need acceptance.

Completion verification is shared between normal execution and recovery inspection.
Installer tests retain recovery after a lost runtime-selection or daemon-start reply,
then verify selected generations without replaying mutations. Changed daemon service
configuration or controller identity refuses completion evidence. Connector tests
inspect a replacement in recovery without starting it and reject an operation changed
during the probe. Private-authority adoption tests exercise both executing and
recovery-required operations with a real isolated owner, rejecting stale receipts.
These checks leave recovery unresolved: they do not yet test a supported recovery
command, original-worker lifetime fencing or recovery with the daemon stopped.

Database tests reject a newer `user_version` while preserving bytes, journal mode
and application rows. Compatibility tests reject absent/older candidate migration
ceilings, admit forward migrations, preserve runtime-only independence and reject
unreadable host schema. Combined inspection rechecks schema after the final
asynchronous connector probe. The worker fixture raises the shutdown checkpoint's
schema and verifies no selector/start mutation occurs, retaining recovery state.
The built daemon's passive `--host-capabilities` command reported schema 39 in an
isolated sanitised home without creating daemon state. This proves migration
guards, not a complete recovery action or permission to roll back application data.

`updates/maintenance/daemon.test.ts` uses a real isolated daemon, private host-control
client, SQLite and independent shell. An admitted request holds final inspection;
ordinary HTTP is refused while version inspection remains available. The shell's
in-memory counter continues while runtime observations are paused. A rejected
dispatch releases maintenance; an accepted lost reply retains it until recovery
fences the unstarted worker, then native title observations catch up with the same
shell PID. Host inspection and worker dispatch are simulated; this does not prove
a complete packaged supervisor upgrade. Log-retention tests hold a real temporary
copy before sync, verify no replacement during maintenance, and reject revival
after shutdown. Production composition is now wired; frontend confirmation and
supported recovery remain release gates.
The final maintenance/programme/checkpoint run passed nine tests in three files.
The remaining selected authority, coordinator, adoption, shutdown, notebook and
retention suites passed; source and strict changed-test typechecks, lint and
formatting passed. The shell fixture now waits for its first instruction rather
than assuming that owner readiness already created its counter file.

Host-update coordinator tests separate review from explicit interruption consent,
retain stages after missing approval, and reject changed inventory, mismatched
consent, revoked authority and independent preflight blockers. They verify older
client reviews omit the new field. Shared control tests bound the approval to
apply requests and refuse transmission to hosts below 25.10. Worker dispatch
checks matching consent before consuming approval and records it before supervisor
commands. These are contract/transaction fixtures; production confirmation and
complete packaged update acceptance remain outstanding.
The initial approval/worker regression run passed 61 tests in six files; the final
approval/impact run passed 52 tests in five files. Source and strict changed-test
typechecks, lint and formatting passed.

`notebooks/notebook-maintenance.test.ts` delays bridge discovery and execution
independently: startup must drain, submitted cells may continue, new controls fail,
and shutdown discards unsent work without reopening admission. The live Jupyter
execution suite pauses during a submitted batch, verifies completion and retains
variables after release. Programme tests use actual runners to hold a later ask,
then release it once or discard it on shutdown. The runtime programme-turn suite
uses a delayed fake provider in an independent owner to verify dispatch admission
ends before its result arrives. Host admission tests bound waiting runner requests
and reject aborted/closed waits. The focused run passed 30 tests in five files,
including the live Jupyter tests. Another ten programme lifecycle and kernel/widget
regression tests passed, along with source and strict test typechecks, lint and
formatting. Production composition and interruption approval remain separate
release gates.

The runtime controller `controls.test.ts` holds an admitted environment control,
rejects later controls, drains its committed result and verifies release does not
replay the rejection. `sessions/session-refs.test.ts` holds native discovery through
a pause and checks exact capture plus irreversible shutdown; `session-service.test.ts`
refuses pausing a live legacy fake agent without interrupting it.
`onboarding-pause.test.ts` uses real temporary marker files to verify current-content
resynchronisation and no watcher revival after disposal. The compilation service
suite keeps an admitted provider alive during maintenance and coalesces watched file
changes after release, while rejecting manual runs. These tests cover individual
pause participants; production composition and adjacent-work interruption approval
remain separate release gates.

`updates/worker/connector.test.ts` checks exact approved identity, stale controller
rejection, confirmed process exit, fresh replacement identity and lost mutation
replies, with simulated supervisor/inspection boundaries. The daemon worker suite
composes connector stop/start around the real installer and checkpoint flow using
mocked connector helpers and adoption verification; a lost connector reply retains
recovery state and cannot replay the transaction. Worker isolation checks reject
nested daemon/connector/updater termination scopes. These are composition checks,
not a packaged native upgrade with real remote registrations.

`updates/preflight/connector.test.ts` covers absent versus offline/ambiguous state,
old managers, wrong nonces, readiness, pinned paths and metadata mismatch.
`connector-process.test.ts` builds the actual connector entry point, copies Node
into an isolated generation and checks its live private replies against public
release metadata with simulated supervisor command replies, including the bundle's `--version` smoke path. It runs no user
profiles/providers or installed services, and confirms process exit before removing
its executable tree. The connector's own inspection suite rejects malformed and
oversized requests while preserving manager operation. Combined preflight rejects
changed connector observations and rechecks owner inventory after the final probe.
These tests prove inspection, not a complete packaged connector upgrade.

`updates/maintenance/pause.test.ts` checks ordered admission drains, reverse release,
shared deadlines, failed phases and irreversible shutdown. The launcher suite uses
an actual isolated shell: an admitted launch finishes before discovery/reconciliation
pause, the same owner executes while its database cursor is held, and observations
catch up after release without another launch. Coordinator tests verify final
inspection occurs after drainage, changed authority/impact aborts before dispatch,
lost dispatch replies retain maintenance, and recovery releases admission only after
the execution claim is free. The worker supervisor suite verifies outgoing evidence
is durable before dispatch and a stale controller cannot consume approval. These
use explicit internal composition; production still needs all daemon participants,
adjacent-work interruption approval and recovery integration before enablement.
