# Code, programmes and owner resources

[Back to persistent runtimes](README.md)

`runtime/lifecycle/code-launch.test.ts` exercises a real programme through the production
compilation HTTP route and opt-in independent owner. Its PID and in-memory counter
survive daemon replacement. Seven subsequent runs trigger pruning without deleting
the surviving programme's managed directory. Explicit stop releases that exact
owner's retention reference; later pruning removes it. Terminal resume starts a
fresh shell without repeating the programme. Runtime-store tests inject a failure
into retention insertion and verify that the entire launch intent rolls back;
failed owner state keeps files protected. Supervision remains deterministic in
these tests, with no installed daemon or native service changes.

The broader runtime/session/compilation/database/host-control run passed 337 tests
and exposed one old-schema fixture that needed to drop the new table before
rewinding its schema version; one native supervisor test was skipped. After that
fixture correction, all 36 database/runtime-store/migration tests in six files
passed. The focused programme-continuity/store run passed 12 tests. Typecheck,
scoped lint and formatting passed.

`runtime/lifecycle/programme-launch.test.ts` now runs actual puddlang runners against real
isolated daemons with fake interactive/headless providers. Each admitted ask has
a durable operation mapping before the provider sees it. Daemon replacement
leaves the accepted turn running; the replacement recovers its private result
while the programme stays interrupted. Explicit cancellation cancels only the
selected turn and leaves an attached runtime alive; a later programme attaches,
completes another ask and explicitly stops it. Provider and terminal PIDs persist.

`runtime/controller/programmes/programme-turns.test.ts` discards a real owner's accepted reply, then
verifies committed-result recovery and one provider invocation. Duplicate
operation delivery, foreign profile scope and failed intent insertion cannot
dispatch a prompt. These tests cover deterministic providers, not native CLIs.

The broad runtime/programme/session/provider/database/host-control run passed 427
tests and found two tests still using the old internal control accessor; one
native supervisor test was skipped. Both tests now use the service readiness/ask
interface. The final programme/headless run passed 35 tests in four files and the
interactive control run passed 12 tests. Typecheck, scoped lint and formatting
passed. Durable spawn-operation ownership, private result reclamation, native
provider/platform verification and installed/default rollout remain gates.

`runtime/lifecycle/programme-spawn.test.ts` holds a fake supervisor dispatch after durable
launch intent, then cancels the programme before allowing the dispatch to finish.
The recorded owner exits cleanly and receives no ask. A manual resume creates a
replacement; after daemon replacement, retrying the old programme cancellation
leaves that replacement running. The ownership record still names the old runtime.

`runtime/controller/programmes/programme-spawn-store.test.ts` injects an ownership-write failure and
proves placement insertion rolls back. Duplicate/cancelled admissions cannot leave
a new placement or runtime intent. Undispatched spawns are excluded from boot
auto-resume, while explicit later resume remains ordinary session recovery.
The first store run exposed fixtures reusing incarnation ids; unique incarnations
corrected the fixtures and both store tests passed. The held-dispatch integration
passed, as did the earlier 59-test programme/launcher/session/migration run.
The broader runtime/programme/session/database/provider-control/host-control run
passed 343 tests in 55 files, with one native supervisor test skipped. Typecheck,
scoped lint and formatting passed. Native platform/provider verification and
installed/default rollout remain outstanding.

`runtime/controller/programmes/turn-retention.test.ts` exercises 300 sequential turns through durable
programme admission and consumption. It verifies unread/running protection,
worst-case escaped reply bytes, rollback after failed intent/observation writes,
conservative migration and monotonic identities even when the newest consumed
outcome is reclaimed. All six store tests pass. The actual-owner programme tests
verify that a recovered lost acknowledgement marks only its exact outcome
consumed, and that full unread retention refuses a new prompt before dispatch.
Consumption records an authorised daemon caller's read, not runner delivery.
Unread-result disposition, host-wide storage accounting and native acceptance
remain open; recent consumed-result reclamation alone does not close those gates.
The runtime/programme/database/session regression run passed 318 tests in 54 files,
with one native supervisor test skipped. The final six-test retention run,
typecheck, scoped lint and formatting passed.

`runtime/state/theme.test.ts` runs a real PTY child that repeatedly issues OSC 10/11
queries and records the returned colours. It verifies launch-time answers,
continued answers without a controller, retained PID/colours on adoption,
placement-fenced changes and the same responder in extra shells. Reconciliation
tests discard an applied colour-update acknowledgement and prove inspection
avoids another change; simulated older state without theme support is skipped.
`runtime/lifecycle/terminal-launch.test.ts` sends existing frontend WebSocket theme reports
through a real isolated daemon, replaces the daemon and checks that colours stay
intact until a new report, then verifies the latest pair seeds a resumed owner.
The focused colour/protocol/daemon run passed 18 tests. This proves PTY response
and routing behaviour, not installed providers' automatic theme selection.
The runtime/PTY/protocol/profile-authority regression run passed 242 tests in
47 files, with one native supervisor test skipped. Typecheck, scoped lint and
formatting passed. The first probe run timed out because its report file was not
private; setting the fixture's mode to `0600` corrected the test.

`runtime/controller/notifications.test.ts` uses a real owner and replacement daemons, with a
private connector sink that records notifications without sending real pushes.
Offline transitions and a native switch produce one current alert with the exact
new placement; a second daemon does not repeat it. A subsequent live completion
produces a fresh id, deliberate stop stays silent, and a normally exiting child
retains its final alert through owner retirement. Exact-condition preview reads
reject a superseded attention id. The initial exit fixture stalled because its
interactive shell ignored SIGTERM; a file gate now makes the shell exit zero.

`runtime/controller/notification-delivery.test.ts` covers coalescing 100 conditions to one,
failed delivery-claim writes, daemon replacement, five-minute expiry, explicit
stops, replacement owners, previews racing resumed work/newer attention/shutdown,
and waiting for reconciliation. Private metadata stores no preview bodies. The
runtime/protocol/profile-authority regression run passed 172 tests in 41 files,
with one native supervisor test skipped. Eight existing agent-preview/connector
tests also passed. The final focused run passed 12 tests, including a 35-owner
case proving an unavailable first page cannot starve ready owners. Typecheck,
scoped lint and formatting passed.
These tests do not prove native provider hooks or operating-system notification
delivery; those remain release gates.

`runtime/controller/terminal-agent.test.ts` starts a fake recognised agent inside an
independent shell and another in an extra terminal tab. Real daemon replacement
retains the main shell/child PIDs, foreground hint and busy evidence; one idle
condition produced offline is delivered once to a private sink. Confirmed child
exit produces an alert while the shell remains running, clears the main hint
despite the extra agent, and creates no native conversation. Deliberate stop stays
silent. `pty/foreground-process.test.ts` checks bounded per-terminal process
inspection, invalid terminal names, changed roots and failed scans. The focused
runtime/process/legacy-monitor run passed 37 tests. The broader runtime/PTY/
protocol/profile-authority regression run passed 292 tests in 52 files, with
one native supervisor test skipped; typecheck, scoped lint and formatting passed.
Native provider process
recognition and Linux terminal selection still require platform acceptance.

`runtime/controller/terminal-agent.test.ts` also verifies main-terminal title recovery before
adoption and after an offline title change, excluding an extra tab's title.
`runtime/state/titles.test.ts` splits OSC 0/1/2 at every character boundary, including ST,
and checks de-animation, bounded partial state and reset across a native switch.
Journal tests coalesce 199 title changes without crossing the native boundary or
mutating an offered page. Reconciliation tests inject a stale-segment title and
verify atomic rollback, then recover both placements' titles while preserving user
and native names. The focused run passed 19 tests in four files.
The broader runtime/PTY/session/protocol run passed 299 tests in 52 files, with
one native supervisor test skipped. Typecheck, scoped lint and formatting passed.

`runtime/lifecycle/service-cleanup.test.ts` covers atomic queue admission/rollback,
migration from schema 38, failed receipt writes, protected owner claims, four
concurrent removals, a 32-owner unavailable page and shutdown during removal.
The real-daemon terminal test waits for automatic cleanup after explicit stop.
Supervisor tests cover launch/dispatch locks, foreign service targets, absent
registrations, lost replies and refusing ambiguous/failed inspection.

On macOS 26.5.2 with Node v22.21.1, the opt-in native supervisor test passed after
adding real owner stop/removal. It explicitly verifies that launchd `bootout`
succeeded before discarding its response; cleanup then inspects absence and
records completion without repeating the removal. The test retains the original
shell PID/state through controller replacement before that stop. All jobs and
homes are temporary; this is not installed-upgrade or native-provider evidence.
The local `launchctl` manual defines non-zero exit codes via `launchctl error`;
code 113 was checked with `launchctl error 113` and a unique nonexistent test
target. No parsing of launchctl's unstable diagnostic text is used. Systemd
absence checks require `LoadState=not-found`, `ActiveState=inactive` and
`SubState=dead`; see the [systemctl manual](https://www.freedesktop.org/software/systemd/man/latest/systemctl).
Linux supervisor execution remains a platform acceptance gate.
The final runtime/database regression run passed 197 tests in 46 files, with
the native supervisor test skipped there and passed separately. Typecheck,
scoped lint and formatting passed.

After grouping runtime source and tests by responsibility, the runtime/provider/
session regression run passed 437 tests in 68 files, with one native supervisor
test skipped. Typecheck, scoped lint and formatting passed. Fixture imports and
the acceptance commands above use the new paths; the `puddler` entry point is
unchanged.

Host release packaging uses the existing builder and native-module staging. Build
and run the packaged-owner test without launching the installed daemon:

```sh
node scripts/build-tarball.mjs --out-dir /tmp/puddle-host-release
PUDDLE_TEST_RUNTIME_RELEASE=/tmp/puddle-host-release/stage/puddled-v0.3.14 PUDDLE_TEST_RUNTIME_ARCHIVE=/tmp/puddle-host-release/puddled-v0.3.14-darwin-arm64.tar.gz node node_modules/vitest/vitest.mjs run packages/daemon/test/runtime/lifecycle/release.test.ts
```

Adjust the version and archive platform to the release being tested. Supplying
`PUDDLE_TEST_RUNTIME_ARCHIVE` exercises the real embedded installer with checksum
verification and `--no-supervisor` inside the isolated home. It forces a same-version
repair of each component separately while the owner has no controller. Each repair
first stages a verified generation and asserts that the selector is unchanged, then
activates the exact receipt without passing an archive or release source again. It
checks the unselected default and old bundle are intact, resolves the new runtime default and
verifies shell continuity after adopting again. Omitting that variable tests the
staged/extracted tree directly. The test uses the archive's
`puddler` wrapper, pinned Node and native modules, checks version/protocol metadata
and a side-effect-free version probe, then preserves the shell PID and variable
through controller replacement before explicit stop. It reuses existing isolated
runtime fixtures and sanitised environments. Both Linux and macOS host release
jobs run this test after building their archive.

The runtime repair dispatches the unmodified packaged update worker through the
existing scripted systemd supervisor fixture. It launches the generated command as
a real detached child and checks the recorded process group against that child's
PID and positive exit evidence. This verifies packaged composition, not native
service-manager lifetime. Successful cleanup observes the ended group without
sending a stop; unconfirmed failure cleanup retains the isolated home. The current
application 26.1/schema 41 archive passed on macOS/Node 22.21.1 in 19.85 seconds,
preserving the original owner's PTY/PID and shell variable.

Local verification on macOS 26.5.2/Node v22.21.1 built the complete darwin-arm64
archive, verified its SHA256 and runtime entries, extracted it, and passed the
packaged-owner test from that extracted tree. Existing daemon/connector version
and puddlang smoke checks passed too. This verifies packaging and private owner
continuity. The archive-install variant also passed on that macOS/Node combination,
preserving the original owner and shell through a same-version repair. Deterministic
CLI installation tests cover fresh/private homes, legacy permission migration,
healthy generation reuse, failed smoke/metadata/activation, competing installers,
legacy inventory and literal wrapper paths. Runtime-only tests verify shared-tree
reuse, independent selection, exact metadata/report agreement, no daemon probe or
supervisor mutation, and the shared bootstrap/inventory path. Launcher tests reject
missing, external and incompatible selections and verify that changing the default
during command construction cannot change the already pinned launch build or its
recorded protocol. Staging tests share the installation fixture and verify complete
tree fingerprints, permission/symlink/dependency changes, receipt/component mismatch,
checksum failure, explicitly unverified local inputs and activation after the source
archive is removed. SSH delivery tests use real shell execution in a temporary home
with relative copied archive/checksum paths. The staged packaged-owner variant passed
on macOS 26.5.2/Node v22.21.1. Full supervised upgrade transactions,
reference-aware collection and native provider/platform gates remain outstanding.
