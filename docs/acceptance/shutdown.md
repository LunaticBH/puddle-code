# Shut down: acceptance

Status: P1a built (2026-12-08). P1b, P1c and P1d are not built, so nothing offers the action yet. Design: [`docs/roadmap/shutdown.md`](../roadmap/shutdown.md). Branch: `chat-mode`.

This document records what actually shipped and how it was verified. Each part updates its row, the automated coverage and the "Not tested" list in the same commit as its behaviour.

## Status

| Package | State | How it was verified | Where |
| --- | --- | --- | --- |
| P1a the live daemon reviews and stops sessions | done | unit, host-control socket and in-process daemon tests in WSL (Linux), see Automated coverage | `shared/src/api/connection/host-shutdown.ts`, `connection-auth.ts`, `ws/messages.ts`, `shared/src/node/host-control.ts` (`hostShutdown`), `daemon/src/host/shutdown/review.ts`, `attempt.ts`, `security/control.ts`, `runtime/lifecycle/launcher.ts` (`fence`), `runtime/transport/connections.ts`, `ws/gateway.ts`, `daemon.ts` |
| P1b the helper stops and restores services | not built | | |
| P1c the CLI engine and the frontend route | not built | | |
| P1d the dialog, the stopped strip and the entries | not built | | |
| P2 stop start at boot or login | not built, only if the owner asks | | |
| P3 other frontends stop retrying | not built | | |
| P4 nohup and none hosts | not built | | |
| P5 Windows, on `windows-native` | not built | | |

## Automated coverage

All runs in the Linux clone inside WSL (Ubuntu 24.04), 2026-12-08.

P1a:

- `shared/test/host-shutdown.test.ts` (8 tests): every command crosses private host control, strict shapes refuse unknown fields and unbounded inputs, the maintenance and online update schemas refuse every shut down command, the frontend status fields are optional for older clients, the frontend route shapes, both WS notices, and `HostControlClient.hostShutdown` refusing an older host and a profile channel before opening anything.
- `daemon/test/host/shutdown/review.test.ts` (8 tests): every `node:child_process` entry point is replaced by one that throws, so the review is shown not to spawn. Owner projection (kind, working, agent hint, huddle lifecycle), blockers (`unsaved`, `unavailable`, `stop_pending`), an owner that never answers becoming `unavailable` at the 3 s deadline with fake timers, a stable fingerprint that changes with an owner's impact, an inventory change during the review, the 1024 owner bound before any inspection, authority before and after, and host facts read from a temporary home without a process.
- `daemon/test/host/shutdown/attempt.test.ts` (17 tests): order huddles, agents, terminals, killed events for agents and terminals only, `changed` for a different fingerprint, an unknown review or a changed impact before anything stops, `unconsented_work` for an agent that started a turn and a terminal that gained an agent hint after acceptance while the others still stop, an unsaved owner never asked to stop, an unconfirmed stop reported once and never sent again (the next review shows `stop_pending`), `huddle_cleanup`, an owner already gone through a huddle's cleanup, the loop finishing every owner after its channel closed, a launch drained by the fence reported as `launched_during_shutdown` with the fence lifted, the fence lifting on channel loss before `services-stopping` and on abandon, `host-stopping` sent only on `services-stopping` and only from the attempt's channel, the fence lifted by abandon from another channel (it was held through channel loss after `services-stopping`, which the review fixes below changed), `host-stopping-cancelled` on abandon, abandon mid-loop leaving later owners planned, `shutdown_in_progress` and `busy`, a reused attempt id, the daemon closing mid-loop, and no authority.
- `daemon/test/host/shutdown/daemon.test.ts` (1 test): a real in-process daemon on an empty temporary home answers review, stop-sessions, status, abandon and a fresh review over a real host-control socket.
- `daemon/test/runtime/lifecycle/launch-fence.test.ts` (4 tests): the fence refuses `launch`, `launchHuddle`, `checkAvailable` and `checkHuddleAvailable` with 409 `host_shutting_down` before anything is read, drains a launch already in flight, creates no timer and holds through a simulated day, and stays up while another fence is held. The in-flight launch waits on an injected service-manager runner, so no real service manager is touched.
- `daemon/test/runtime/transport/stop-discovery.test.ts` (2 tests): ten sequential stops each see their owner's retirement within 1.25 s of the disconnect (the stop waits 15 s), with fake timers and fake owners. Before the fix the test failed at the second stop, which waited 2 s: the delay doubled with each stop and reached 16 s at the fifth. A disconnect without a stop request keeps the growing backoff.
- `daemon/test/security/host-shutdown.test.ts` (7 tests): correlation and release of the channel on socket close, a profile-scoped channel answered `rejected` for review, stop-sessions and abandon with the handler never called, an unopened channel refused, an accepted stop kept as answered when the lease lapses after acceptance while a read is withheld, `unavailable` without composition, and a malformed command closing the channel.
- `daemon/test/security/profile-access.test.ts`: `/api/host/shutdown` is 403 for a remote profile lease (GET and POST), and both WS notices reach a local viewer and never a profile-scoped one.
- `connector/test/authority.test.ts`: the connector refuses `/api/host/shutdown`, `/frontend/shutdown` and `/frontend/status`.
- `web/test/lib/transport/ws-manager.test.ts`: a server message type the browser does not know is dropped and the socket stays connected, which is how a browser older than 28.57 meets the two notices.

Totals of the last runs: shared 7 files and 82 tests passed. Daemon 29 files and 163 tests passed: the new files above with `runtime/controller/controls.test.ts` (stop intent persisted before the one send, a lost acknowledgement observed and never resent), `session-controls.test.ts`, `runtime/lifecycle/launcher.test.ts`, `runtime/transport/connections.test.ts` and `launch-connections.test.ts`, `runtime/daemon-ownership.test.ts`, `host/removal/runtimes.test.ts`, `updates/catalogue/control.test.ts` and every file in `test/security/`. `huddle/control/authoring.test.ts` 25 passed. Connector `authority.test.ts` 24 passed. Web `ws-manager.test.ts` 22 passed. `S typecheck` and `S lint` exit 0.

P1a review fixes (2026-12-08), after an independent review of P1a:

- Fixed: the engine channel closing after `services-stopping`, on a daemon still running, left the launch fence up until a restart. It now lifts the fence and sends `host-stopping-cancelled` once. `attempt.test.ts`: "lifts the fence and withdraws host-stopping when the engine channel closes after it" failed before the fix and passes. "withdraws nothing when the channel closes because the daemon itself is stopping" covers the successful stop.
- Fixed: stopping a huddle could end a turn in an agent it spawned without consent, through its stop-owned cleanup. The huddle's review callback now refuses `unconsented_work` when a live spawned agent is working and was not consented. `attempt.test.ts`: "leaves a huddle running when an agent it spawned started working after the review" failed before and passes. "stops a huddle whose spawned agents are idle or consented" checks the ordinary case.
- Fixed: an owner that exited by itself after the review was reported as `stopped`. It is now `not_stopped` with reason `changed`, unless a stop request was recorded. "reports an owner that exited by itself after the review as changed" failed before and passes.
- Fixed: a session title over 128 astral characters failed the whole review. `review.test.ts`: "bounds a title of astral characters by UTF-16 length" failed with a ZodError before and passes.
- Added: `daemon/test/host/shutdown/real-controls.test.ts` (4 tests) composes the attempt with the real `RuntimeControls` queue and a real runtime store, with only the owner transport faked: unconsented work records no stop intent and sends no stop, the intent is durable before the one send, and a lost acknowledgement gives `stop_unconfirmed` with one send, none on status, none on a second attempt (`stop_pending`), on an injected clock. It also covers `RuntimeStore.huddleSpawnedSessions`.
- Not changed: `pause()`/`resume()` on `HostControlClient` belong to P1c, recorded under Deviations in the plan.

Runs: `review.test.ts` 9 passed, `attempt.test.ts` 22 passed, `real-controls.test.ts` 4 passed. With the neighbours (`host/shutdown/`, `runtime/controller/controls.test.ts`, `session-controls.test.ts`, `runtime/lifecycle/launch-fence.test.ts`, `launcher.test.ts`, `runtime/transport/stop-discovery.test.ts`, every file in `test/security/`, `host/removal/runtimes.test.ts`): 23 files and 143 tests passed. `S typecheck` and `S lint` exit 0.

## Manual acceptance

To be run once P1d offers the action. Each run uses a test home and test sessions, never the owner's working sessions.

1. systemd host: start an agent mid-turn, an idle agent, a terminal running an agent and an armed huddle. Open Shut down. Check the working sessions are named under Working now and the others under Running. Confirm. Check each session is exited, the agent's transcript is intact, `systemctl --user status` shows puddled and the connector stopped and still enabled, and resuming the agent reopens its conversation at its prompt.
2. launchd host: the same, with `launchctl print gui/<uid>/<label>` showing both jobs not running and still loaded.
3. SSH-attached host: the same, then check the next launch starts the daemon and the strip clears.
4. A second Shut down after relaunch succeeds and the connector is running again after the relaunch.
5. Start a turn in an idle agent after opening the dialog, then confirm: that agent is left running and named as such.

## Not tested

- No real runtime owner process, agent or huddle was stopped by the attempt. `real-controls.test.ts` uses the real `RuntimeControls` with a faked owner transport. `HuddleControls.stop` is not composed with the attempt in any test, and a huddle's real stop-owned cleanup is not exercised with it.
- The connector `stopped` value is never produced by the daemon's review, which cannot tell a stopped connector from an absent one without a service manager. The helper (P1b) can.
- Everything in P1b, P1c and P1d, and every manual script above.
