# Operation store and recovery evidence

[Back to persistent runtimes](README.md)

The private operation-store tests run with the normal daemon suite:

```sh
node node_modules/vitest/vitest.mjs run packages/daemon/test/updates/operations
```

They verify exact component stages, revision fencing, approval invalidation,
single-use dispatch, mutually exclusive workers, retained uncertainty, positive
recovery requirements, bounded history and fail-closed storage. Injected write
failures before/after rename prove that a replacement controller inspects the
persisted state rather than repeating dispatch. An isolated bundled child process
holds an actual SQLite OS claim; a competing worker is refused, SIGKILL releases
the lock, and a replacement still refuses to replay the consumed operation. This
child executes no installer or daemon. The runtime/operation regression run passed
200 tests on macOS 26.5.2/Node v22.21.1, with the packaged-owner and native-supervisor
opt-in tests skipped in that run. These tests establish bookkeeping and fencing,
not supervisor lifetime, host-impact authorisation or successful installed updates.

The worker suite under `test/updates/worker/` exercises exact activation through the
canonical installer, real generation selection and receipt verification, changed
candidates, false success output, lost activation replies and consumed dispatches.
Supervisor tests verify independent systemd/launchd definitions, pinned executables,
bounded lifetime, single dispatch and recovery fencing. These command-runner fixtures
do not prove native supervisor lifetime. The packaged-owner test above additionally
executes the actual archive's `host-update.mjs` for runtime-default repairs while the
original shell keeps its PID and variable; its supervisor dispatch remains a fixture.
Use a freshly built archive containing the updater and embedded installer for that
test. Daemon replacement, actual updater survival across native daemon/connector
restarts, host-impact approval and completed-job cleanup remain release gates.
The installation/updater and targeted runtime/storage/compilation regression runs
passed 148 tests across 18 files on macOS 26.5.2/Node v22.21.1. The host archive,
CLI and desktop bundles built successfully; archive smoke checks include the passive
updater version command. Loopback upgrade fixtures require socket permissions.

The compatibility suite under `test/updates/preflight/` verifies passive candidate
metadata, release-version skew, supported runtime majors, independent application
and remote checks, unknown owners, unavailable owners and inventory changes during
inspection. All 20 tests passed on macOS 26.5.2/Node v22.21.1, alongside the real
daemon ownership, terminal gateway and missing-agent regressions. A freshly built
0.4.0 test archive passed the packaged-owner test, including its passive capability
metadata and runtime-default update with the original shell PID and variable
intact. CLI and desktop builds passed. This establishes compatibility inspection
and runtime-default continuity; it does not establish full update preflight,
installed daemon replacement or the required standard backend rollout for 0.4.0.

The interruption inventory uses the existing managers rather than scanning for
process names or inferring live execution from session rows. The preflight,
compilation, puddlang, notebook and daemon-ownership/gateway checks passed 48 tests
on macOS 26.5.2/Node v22.21.1. Real temporary PTYs verify stable observations and
replacement under the same stream; installed Jupyter verifies idle state, new runs,
kernel restart and shutdown. Compilation tests include in-flight builds and failed
eager watchers; programme shutdown clears its runner inventory without replay.
These observations do not prove a quiescence barrier or authorise an interruption.

The combined inspection/storage/daemon-ownership regression run passed 53 tests
across nine files on macOS 26.5.2/Node v22.21.1. Capacity fixtures cover bytes,
inodes, unavailable/coalesced probes and persistence degradation during inspection.
Integrated tests bind evidence to exact operations/stages, reject impact changes
during inspection and exercise the durable store's stale-approval invalidation;
normal journal progress and changing healthy free space retain stable evidence.
TypeScript, scoped lint and formatting checks passed. Capacity checks neither
reserve space nor prove migration size, and these tests do not exercise staging
admission, host-authority approval or a quiescence barrier.

Supervisor inspection is included in the combined preflight. The host/preflight,
worker-dispatch and daemon-ownership regression run passed 65 tests across nine
files on macOS 26.5.2/Node v22.21.1. Fixtures cover invalid/shared/symlinked markers,
absent managers, stale PIDs, pending systemd reloads and changed invocation identity.
The separate native macOS test passed against a uniquely named temporary launchd
job, detecting its changed PID after restart and removing its registration:

```sh
PUDDLE_TEST_RUNTIME_SUPERVISOR=1 node node_modules/vitest/vitest.mjs run packages/daemon/test/host/supervision/inspection-live.test.ts
```

This test never starts the installed daemon. The inspection uses documented
`launchctl list` columns after verifying the caller's GUI manager and user, and
only exit status from `print`; it does not parse
diagnostic output. Systemd inspection uses the current `MainPID`, invocation and
control group ([property reference](https://www.freedesktop.org/software/systemd/man/latest/org.freedesktop.systemd1.html)).
The final targeted checks passed 31 deterministic tests plus the native test,
including refusal of same-labelled jobs in a different manager context and an
explicit absence check before removing the temporary job's files.
Native Linux inspection, the dispatched updater's own service isolation, recorded
restart targets and full daemon-upgrade verification remain unproven.

Private update-control verification on macOS 26.5.2/Node v22.21.1 passed 106 tests
across 15 files (updates, security, CLI preparation and shared schemas), followed by
28 checks across six files for authority, worker dispatch, launcher compatibility
and real isolated daemon/terminal continuity. The latter run includes two new
transport/dispatch expiry checks. The existing daemon restart fixture now verifies
that a private update operation retains its identity across controller replacement
and remains observable/cancellable while its independent shell stays alive.
Fixtures cover profile denial, independent lease renewal, concurrent callers,
authority expiry, stale fingerprints, changed connection generations and uncertain
stage/dispatch replies without replay. TypeScript, scoped lint/formatting and both
CLI and desktop builds passed. The coordinator's inspection and supervisor dispatch
are deterministic fixtures; these results do not prove actual runtime activation
through private control or complete daemon replacement. Public commands and frontend
integration remain required for the standard 0.4.0 behaviour.

Runtime CLI integration passed 80 checks across seven files, covering local/SSH
private control, stage coalescing, changed leases/inspection, lost apply replies,
recoverable worker failures, exact cancellation and existing launcher handshakes.
The install command keeps its transport open until asynchronous installation ends.
The built CLI connection-lifecycle suite passed all five checks.

Native runtime-update verification passed on macOS 26.5.2/Node v22.21.1 with a
fresh local 0.4.0 archive (application 25.7, remote 4, runtime 1.0). This runs the
built CLI against a sanitised temporary installation and actual packaged daemon,
uses actual preflight and the pinned launchd one-shot worker, and checks the exact
verified runtime selection. Daemon PID, selected daemon generation and supervisor
metadata remain unchanged. The test explicitly removes its unique worker job and
proves registration absence before deleting the temporary home:

```sh
PUDDLE_TEST_RUNTIME_SUPERVISOR=1 PUDDLE_TEST_RUNTIME_ARCHIVE=/absolute/path/puddled-v0.4.0-darwin-arm64.tar.gz node node_modules/vitest/vitest.mjs run --root packages/cli --config vitest.e2e.config.ts e2e/runtime-update.test.ts
```

The archive needs its adjacent `.sha256` file. The packaged-owner continuity test
also passed with this new archive, preserving its PID and in-memory shell variable
through runtime-default replacement. These are separate checks: the native updater
test proves runtime selection through the public command, while the owner test
proves continued execution across selection/controller changes. Neither proves a
native daemon-update transaction, Linux supervision, provider acceptance or default
ownership rollout. Runtime removal and combined host transactions remain pending.
