# Activation, checkpoint and adoption checks

[Back to persistent runtimes](README.md)

`updates/worker/daemon/execute.test.ts` uses the actual installer, SQLite checkpoint
and controller claims with simulated supervisor commands and a mocked adoption
verifier. Daemon-only and combined selection follow stop/select/start/verify; lost
stop, selection or startup replies and changed configuration retain recovery state
without replay. The separate adoption tests below exercise the real verifier.
`updates/worker/daemon/stop.test.ts` drains an actual isolated daemon with a live
shell owner, proves the worker holds the released controller claim during selection,
and adopts the same runtime afterwards. Worker isolation tests reject a wrong PID,
same service or nested systemd termination scope.

`host/supervision/replacement.test.ts` checks both service command families,
configuration changes, stale invocations and unknown launchd errors. The native
`replacement-live.test.ts`, gated by `PUDDLE_TEST_RUNTIME_SUPERVISOR=1`, passed on
macOS 26.5.2: uniquely named temporary daemon and connector KeepAlive jobs stop through
`bootout`, retain their exact plist/custom environment, and start through `bootstrap`. Its
registration and process must be gone before fixture files are removed. It runs
no installed daemon or provider. These checks do not establish native Linux or a
complete packaged daemon/connector upgrade; public daemon dispatch remains disabled.

`packages/daemon/test/updates/checkpoints/adoption.test.ts` combines an isolated
shell owner with staged metadata and private control/HTTP fixtures. It checks
new controller epochs, exact generation paths, launch identities, committed cursors,
settled placement bindings and confirmed final exits. A worker observation must
carry a new nonce and pass both live control authority and authenticated HTTP checks;
stale receipts and changed PID records fail. A blocked SQLite flush cannot refresh
a receipt, and additive metadata remains included in its checkpoint digest without
breaking compatible readers. These fixtures inject executable paths
and do not prove packaged daemon activation. Shared tests gate nonce requests on
application 25.8 and require an exact operation id.

`packages/daemon/test/updates/checkpoints/store.test.ts` covers accepted dispatch
identity, bounded inventories, immutable private checkpoint files, cursor/schema
evidence and final exits during drainage. A real SQLite reader blocks the WAL
flush and must prevent checkpoint publication until released. A failed checkpoint callback retains
the controller claim. An isolated daemon holds client work across shutdown,
selects an accepted worker hand-off through ordinary `stop()`, publishes only after
drainage and preserves a shell owner for replacement adoption. The replacement's
ordinary shutdown does not reuse or overwrite that checkpoint. The separate
`updates/worker/shutdown.test.ts` covers exact controller/PID and dispatch/revision
binding, execution phases, runtime-only exclusion, recovery fencing and missing or
damaged metadata. These private metadata fixtures never dispatch an installed worker.
This is shutdown evidence; it does not establish update activation or verified
replacement receipt handling.

`packages/daemon/test/runtime/lifecycle/default-launch.test.ts` starts isolated
daemons without a runtime override. Missing supervision and missing installation
must refuse launch without a daemon PTY or prepared owner. A held service-manager
probe cannot dispatch after shutdown begins. These checks use fake probes and no
installed service. The separate `default-launch-live.test.ts`, gated by
`PUDDLE_TEST_RUNTIME_SUPERVISOR=1`, passed on macOS 26.5.2: a sanitised temporary
daemon with no runtime override resolves an installed fixture release, launches
one native launchd owner, and adopts the same live shell PID after daemon
replacement. It then stops the runtime and verifies its exact test registration
is absent. This does not prove transactional daemon upgrades or Linux lifetimes.

Client admission and shutdown checks:

```sh
node node_modules/vitest/vitest.mjs run packages/daemon/test/host/lifecycle packages/daemon/test/http/app.test.ts packages/daemon/test/pty/ws-gateway-output.test.ts packages/daemon/test/pty/shutdown.test.ts
```

These cover refused writes without replay, continued terminal output/status,
authenticated version inspection, bounded drains, stale pause releases and an
isolated temporary daemon retaining SQLite until admitted work settles. The PTY
spawn test uses a fake child; the daemon shutdown test starts no agents. They
establish client admission, not background-writer quiescence or upgrade adoption.
An injected runtime connection drain failure also verifies that shutdown remains
closed to requests while retaining SQLite for outstanding callbacks.

The lifecycle suite also checks coalesced upkeep, a four-worker sweep of 100 items,
bounded job counts and drain deadlines. Its temporary daemon holds a fake account
probe across shutdown and verifies the logged-in result in the reopened database.
The conversation-share suite holds status-triggered adoption across shutdown;
the onboarding-shutdown test rejects late watcher installation and callbacks.
These cover specific background writers, not a complete maintenance checkpoint.

`packages/daemon/test/sessions/conversation-catalogue.test.ts` additionally holds
adapter discovery and Git mapping across catalogue disposal, verifies that late
results cannot create placements or mark conversations missing, and checks that
disposal waits for in-flight helper reads without reinstalling watchers. Other
background writers and reversible update checkpoints remain separate gates.

Catalogue pause checks additionally verify a fresh post-release scan, replacement
watcher identity, and coalesced recovery when repeated cancellations occur before
the old discovery call settles. Paused scans do not advance missing observations;
disposing the catalogue remains irreversible even if an old hold is released.

`packages/daemon/test/runtime/controller/checkpoint.test.ts` exercises reversible
reconciliation pauses against an isolated owner. A shell increments its in-memory
counter while the daemon's committed cursor remains fixed, then retains the same
PID/counter after journal catch-up. A delayed event response cannot commit after
the pause, and releasing a hold cannot undo closure. This proves the reconciler's
checkpoint boundary, not the complete host update transaction.

Runtime transport connection tests pause discovery during an admitted attachment,
verify installation of its output listener, disconnect the viewer while paused,
then prove owner PID and shell state survive resumed discovery. Notification and
service-cleanup tests hold a preview or supervisor result across a pause and check
that the durable record stays pending until release and reinspection. These use
isolated owners and fake supervisor removals; no installed service is changed.

`packages/daemon/test/sessions/session-refs.test.ts` verifies that preset and minted
native-ref captures already in progress commit before shutdown finishes, that a
pending pre-spawn snapshot cannot start a child afterwards, and that coalesced late
recovery drains without admitting another scan. It uses fake adapters and real
temporary stores; no provider executable is launched or native conversation guessed.

The session-service suite also holds a direct native clear callback at its PTY
rebind boundary while shutdown begins. The drain must wait for its durable switch
event and preserve the PID/ref, while later provider callbacks are refused.

`packages/daemon/test/agents/accounts/observations.test.ts` holds login checks over
closure, serialises startup/login results, coalesces repeated exits, and retains
stored flags for absent binaries or failed probes. The daemon lifecycle and end-to-end
account/login suites verify that production composition drains these observations
before closing SQLite. Checks use fake adapters and never read credentials.

Run from the repository root with dependencies installed:

```sh
node node_modules/typescript/bin/tsc -b packages/shared packages/daemon
node node_modules/vitest/vitest.mjs run packages/shared/test/runtime.test.ts packages/daemon/test/runtime packages/daemon/test/db packages/daemon/test/agents
```

The isolated tests create private temporary homes and a bundled test owner. They
run `/bin/sh` with a sanitised environment and never launch the installed daemon,
desktop or a real provider CLI. The host suite checks shell PID and an in-memory
variable across controller replacement and controller `SIGKILL`; echo is disabled
so the proof cannot be satisfied by echoing the submitted input.

Journal checks cover disconnected shell exits, retained final records,
controller-specific acknowledgement boundaries, duplicate acknowledgement,
pagination, stale cursors, private record identity, encoded-byte/count limits,
stalled writes and disk failure/backoff. Event replay is observation recovery;
no test obtains continuity by replaying an agent command.

Provider fixtures exercise both interactive/headless resource preparation, exact
lifecycle events while disconnected, native conversation collisions, nonce/Origin
denials and installed-version fallback. A separate Codex fixture runs the real
adapter and proxy against a fake executable/app-server; its counter and PIDs
survive controller replacement. The fake app-server ignores SIGTERM so cleanup
must wait for the adapter's forced-exit fallback. These fixtures require no
installed provider CLI and do not prove a native provider's hook contract.

Turn-control fixtures deliberately stop reading the admission response before
dispatch, then replace the controller and recover the result while asserting a
single provider invocation. They also cover native identity changes, cancellation,
human takeover, owner exit, bounded UTF-8 replies and reserved journal capacity.
These checks do not yet cover a production puddlang run surviving/reconciling an
application upgrade; interrupted programmes must still never be replayed.

Helper checks run two different pinned builds through one reinstalled account
dispatcher and verify literal shell paths/arguments, bounded private manifests,
the selected Node executable and refusal to use fallback code when pinned files
are absent. Generated Claude/Gemini lifecycle and turn hooks run with replaced
account helpers; turn records stay in the owner's mutable directory and are
removed on control disposal. OpenCode loader selection and Claude status-line
capture/migration are covered separately. A live fake runtime verifies that its
provider control and PTY receive owned paths despite captured environment
overrides. These checks do not prove release-tree retention or native CLI loading.

Shell-observation checks send chunk-split OSC reports while the controller is
disconnected, adopt the same shell PID, recover private values/unsets/empty values
and cwd, and open a new shell with the current captured environment before any
daemon acknowledgement. Saved terminal logs/screens and ordinary inspection
must contain neither the value nor its base64 payload. Other cases exercise
capture disable/re-enable/purge, denied names, UTF-8/count limits, bounded warning
deduplication, journal pressure and coalescing across offered cursors without
crossing lifecycle/control barriers. Production settings and database application
are not covered until that integration exists.

Segment continuity uses a fake provider with two independent PTYs and two exact
native switches while its controller is absent. Gate files order output relative
to hook observations without replaying commands. The test verifies unchanged
main/shell PIDs and variables, retained mouse tracking/encoding, correctly
separated raw logs, historical checkpoints excluding later output, and final exit
checkpoints. Unit cases cover capture/write pressure, conservative byte/segment
budgets, malformed addresses and owner identity mismatches. Checkpoint gaps never
authorise using a different segment. Production placement binding, input fencing
across placement switches, retention and budget reclamation remain open.
