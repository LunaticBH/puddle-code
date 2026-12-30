# Native supervision and terminal continuity

[Back to persistent runtimes](README.md)

## Native macOS supervision

From a logged-in macOS GUI user account with a working `launchctl gui/<uid>`
domain, enable the additional integration test:

```sh
PUDDLE_TEST_RUNTIME_SUPERVISOR=1 node node_modules/vitest/vitest.mjs run --project daemon packages/daemon/test/runtime/lifecycle/supervisor-live.test.ts
```

This creates two uniquely labelled temporary jobs: a runtime owner and a mock
daemon controller. It restarts the controller with `launchctl kickstart -k`,
checks that the controller PID and ownership epoch change, and verifies that the
runtime shell keeps its original PID and variable. Test executables and native
dependencies are staged outside Desktop/Documents so launchd does not depend on
terminal-granted directory access. The `finally` path removes both test jobs and
waits for runtime ownership to be released before deleting their files.

Recorded foundation verification, 2026-11-03: macOS 26.5.2, Node v22.21.1. The
runtime/shared/database/adapter run with this flag passed 202 tests in 29 files.
After the final first-conversation binding refinement, all 24 focused protocol,
journal and turn-control tests passed; typecheck, lint and formatting also passed.
The native test verifies separate launchd jobs, not a released daemon upgrade or
real provider sidecars.

After helper ownership/dispatch changes on the same platform, the broader run
passed 208 tests in 29 files, with the opt-in native supervisor test skipped.
The additional lifecycle and status-line cases passed in a 16-test focused run.
These results extend the helper evidence; they do not replace the earlier native
supervisor result or close the production release gates.

After private shell-observation retention and current-environment injection, the
runtime/shared/database/adapter suites plus `packages/daemon/test/pty` passed
297 tests in 39 files on the same platform; the opt-in native supervisor test was
skipped. Typecheck, scoped lint and formatting passed. This includes provider
control/main-PTY seed propagation and newly opened shells using observations that
the controller has not yet acknowledged.

After live-emulator/history separation, that same combined suite passed 302 tests
in 41 files, with the opt-in native supervisor test skipped. The final privacy
check also scans the separate `screens/` and `segments/` directories for captured
values and encoded payloads. This is fake-provider continuity evidence; it does
not prove real provider hook ordering or production placement adoption.

Placement-binding checks use a real isolated application database and fake provider.
They commit ordered native switches before binding the owner, deliberately leave
the binding response unread, reopen the database and replace the controller, then
verify identical PTY/sidecar PIDs and the retained shell variable. Stale commands
cannot write input, resize, create/kill shells, stop the runtime, start/cancel a
turn or change/purge captured environment. Deterministic fixture-only journal
gates also switch native refs while turn/capture/purge admission is awaiting
persistence; the resumed commands must fail without effects. Store tests cover
transaction rollback, immutable segment mappings, predecessor checks, closure,
retention and refusal to invent history for older experimental bindings.

The combined runtime/shared/database/adapter/PTY suite passed 306 tests in 42
files on macOS with the native supervisor test skipped. After adding the final
admission-race cases and immutable-conversation guard, the focused binding/store
suite passed all 12 tests. Typecheck and scoped lint passed. These checks do not
establish production SessionService adoption or installed-upgrade continuity.
The final runtime-only rerun passed 78 tests in 16 files, with the opt-in native
supervisor test skipped.

Boot ownership protection is now wired into the production composition root.
`runtime/daemon-ownership.test.ts` starts that daemon in a separate sanitised
process with a temporary application database and an independently owned shell.
It verifies successful inspection, rejected credentials and mismatched build
metadata across daemon start/stop cycles; the shell retains its PID and variable,
no interruption/resume events are invented. Authenticated observations now
commit and receive acknowledgement; rejected owners preserve the last committed
cursor. HTTP kill/resume/archive and legacy WebSocket controls reject
unreconciled external ownership. A snapshot-await race rechecks the same guard
before replay/resize. This still does not provide a usable external terminal attachment.

The runtime/session/PTY/host-control regression run passed 313 tests in 41 files
with the opt-in native supervisor test skipped. The final focused ownership,
store and gateway run passed 17 tests. Typecheck, scoped lint and formatting
passed. Installed upgrades and native provider/platform gates remain outstanding.


`runtime/controller/reconcile.test.ts` injects a database failure midway through a native
switch page and verifies complete rollback, including private environment and turn
state. Successful replay creates each placement/audit event once. It also covers
missing history, denied environment names, stale generations, premature owner
acknowledgement and the private result-retention bound.
`runtime/daemon-adoption.test.ts` completes a fake-provider turn and switches native
conversations twice while the controller is absent, then starts the real isolated
daemon. It checks exact recovered refs, private results, environment, committed
acknowledgement and live switch reconciliation across two daemon lifetimes. Main
PTY/sidecar PIDs and a shell variable survive; stale placement input is rejected
and the provider turn executes once. This is fake-provider reconciliation evidence,
not native provider or installed-upgrade acceptance.

The runtime/database/session/PTY/host-control regression run passed 332 tests in
44 files, with the opt-in native supervisor test skipped. Typecheck, scoped lint
and formatting passed. Production command routing, programme result consumption
and retention reclamation remain outstanding.


`runtime/controller/recovery.test.ts` now exercises a dropped control stream followed by
bounded reconnect, preserving the original shell PID and variable. Natural exit
retires the binding once; abrupt owner loss becomes interrupted only after the
exclusive claim is acquired. Tests fence delayed/unstarted launches, collect a
provider launch that failed before creating a PTY, retain interrupted private turn
outcomes and refuse incomplete journals. A failure in the second recovered page
rolls back both pages and emits no placement-switch notification. Real isolated
daemon boots verify natural exit with auto-resume enabled and terminal loss with
auto-resume both disabled and enabled. The enabled case still uses the current
legacy launch backend; it does not prove production persistent-runtime creation.
Supervisor registration cleanup and orphan-sidecar recovery remain release gates.

The expanded runtime/database/session/PTY/host-control suite passed 342 tests in
45 files, with the native supervisor test skipped. The final focused recovery and
daemon-adoption run passed 12 tests. Typecheck, scoped lint and formatting passed.


`runtime/controller/terminal-gateway.test.ts` now attaches real WebSockets to an isolated
production daemon controlling the fake-provider owner. Two daemon lifetimes
preserve the main PID, shell variable and terminal input; `stty size` verifies
resize delivery. A native switch closes stale viewers, the new placement receives
live output, and the old placement restores its own checkpoint without later
output or write access. A third daemon boot after owner exit restores the final checkpoint
without restarting the agent. `runtime/controller/terminal-view.test.ts` checks snapshot cursor
filtering, authority revocation during capture, native-switch/disconnect fences,
bounded queues, exit during capture and ordered Unicode paste chunks. A lost chunk
response abandons remaining input. Recovery tests also verify explicit selection
of the legacy backend after a later legacy resume, preserving historical identity.
Additional-shell/session controls, creation, notifications, ports, themes and
production retention remain integration gates.


The terminal integration regression run passed 348 tests, with one onboarding
watcher timeout and the native supervisor test skipped. The watcher passed in
isolation, then all 41 session-service tests passed together. The final focused
terminal/migration/reconciliation run passed 11 tests; the extended owner-exit
checkpoint test also passed. Typecheck, scoped lint and formatting passed.
Migration coverage deliberately leaves older historical generations unresolved
when only current live terminal evidence exists.

`runtime/controller/session-controls.test.ts` exercises the real isolated daemon and a
separate runtime owner through HTTP and WebSockets. Concurrent shell creation
produces distinct terminal ids; profile capture changes reach the owner; new
shells use its current gate; purge returns the exact cleared count. Individual
shell termination leaves the owner alive. After the main terminal exits, archive
still stops the remaining shells and requires a complete clean exit record.
`runtime/controller/controls.test.ts` covers a lost stop acknowledgement, stop intent before
dispatch, queued authority revocation and refusal to confirm incomplete cleanup.
Recovery tests suppress auto-resume after explicit stop intent; worktree tests
refuse forced pruning until clean exit is confirmed. Project archive stops
dispatching after request authority expires. Missing request authority fails closed.

The broader runtime/database/session/PTY/host-control/security/worktree regression
run passed 425 tests in 59 files, with the native supervisor test skipped. After
extending project-archive authority checks, the final seven-file session, route,
network and runtime-control run passed 110 tests. Typecheck, scoped lint and
formatting passed. The earlier run exposed a stale security mock and a test that
read the first PTY prompt frame before the complete prompt arrived; both fixtures
were corrected before the passing regression run. Native supervisor/provider and
installed-upgrade acceptance remain unverified.

The terminal gateway acceptance test now starts a real loopback preview server in
an extra runtime PTY. Two daemon lifetimes discover and forward the same server
PID and response. A native switch invalidates the old placement's port list and
forwarding, while the new placement keeps the listener. The fake provider's
internal sidecar port remains excluded, and ended owners expose no ports.
`runtime/controller/processes.test.ts` covers live inspection, unbound/ended owners,
disconnection, immediate event invalidation and owner loss during a pending scan.
Network tests cover overlapping scans without stale cache replacement. Cached
owner references are bounded to 256 placements.

The final runtime/network/profile-authority run passed 63 tests in seven files.
Typecheck, scoped lint and formatting passed. This verifies loopback forwarding
through the production daemon; installed SSH upgrades and native provider ports
still require their platform acceptance runs.

`runtime/lifecycle/launcher.test.ts` now dispatches an owner through a deterministic fake
supervisor after asserting that launch context and SQLite intent already exist.
Retirement and supervisor collection refuse the held launch claim. A deliberately
lost supervisor reply still produces one owner, with the expected baseline/captured
environment precedence and pinned shell hooks. Shutdown preserves an unconfirmed
launch for reconciliation without another dispatch; missing pinned hooks fail.

`runtime/lifecycle/terminal-launch.test.ts` starts the real isolated daemon with the explicit
runtime composition option. HTTP terminal creation produces an independent owner;
WebSocket input establishes a shell variable and cwd. Daemon replacement preserves
that PID and variable. Explicit kill/resume creates a different runtime and a fresh
shell; archive confirms clean shutdown. Fake supervision only establishes the
process and integration behaviour, not native systemd/launchd or installed upgrades.
Code-execution terminals joined this opt-in path in the subsequent verification
below, with durable managed-run retention and external exit observation.

The broader runtime/session/PTY/host-control run passed 349 tests in 50 files,
with the native supervisor test skipped. The final six-file launcher, supervisor,
shell-observation and code-terminal/provider run passed 35 tests. Typecheck,
scoped lint and formatting passed. Agent launch and code-run retention received
subsequent coverage below; default installed selection and native supervisor/provider
acceptance remain release gates.

`runtime/lifecycle/agent-launch.test.ts` now exercises HTTP interactive-agent creation using
the opt-in launcher, preserving the main PTY PID and a fake provider's sidecar
through daemon replacement and an exact native switch while disconnected. An
explicit kill/resume creates a new owner with the exact switched ref. A preset-id
provider seeds its ref before dispatch and retains `native_sync: fallback` when
it has no supported lifecycle channel. No installed agent is used.

`runtime/controller/session-refs.test.ts` checks private launch identity, exclusion of earlier
native ids and refusal of ambiguous or inconsistent discovery. The launcher test
also exercises a confirmed pre-agent failure with a preset ref: final observations
reconcile, exclusive retirement still applies and dispatch happens once. Journal
tests verify that native events alone cannot promote fallback synchronisation.

The runtime/session/provider/puddlang/PTY/database/host-control regression run passed
511 tests in 70 files, with one native supervisor test skipped. The final journal
regression passed all three tests. Typecheck, scoped lint and formatting passed.
This is fake-provider and deterministic-supervisor evidence; headless/programme
routing, default installed selection and native platform/provider checks remain
release gates.
