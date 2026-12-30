# Release notes, archives and ownership fixtures

[Back to persistent runtimes](README.md)

## Automated foundation checks

Release notes use the four component sections in `CHANGELOG.md`. After installation,
verify that frontend notes survive the application restart, daemon notes follow the
running version after reconnection, and runtime notes follow the selected default
without claiming that existing owners restarted. A combined installation must show
both relevant sections. Repeated status events and reloads must not reopen already
rendered notes; a new installed version must open once. Missing legacy notes must
not display another release's content. Check local/SSH and paired-browser views,
including the remote project overview, sanitised read-only Markdown, and no file
or embedded-asset requests from the preview. Protocol remains 26.1; remote 5 and
runtime 1.0 are unchanged.

The final local archive verification recorded the 0.4.0 macOS arm64 archive from source `7d2825d`, its SHA-256,
and the passing packaged updater/runtime and authenticated release-notes check
(19.48 seconds). Four separate
native launchd checks passed in 187.22 seconds with exact fixture job/process
cleanup. That native run began before the final narrow storage fix landed; its
source timing and unique-label limitations are recorded separately from the final
archive. Neither result establishes installed production or real-provider acceptance.

The combined update gates under `daemon/test/updates/continuity/` build actual
daemon/runtime/updater archives, use the canonical installer and verify adoption
plus unchanged runtime/shell PIDs, shell variables, cwd and a background job.
New terminals must select the updated runtime build. Both synthetic release labels
use current source; these tests do not establish historical-release migration.

`remote-update.test.ts` additionally bundles the actual connector and drives
encrypted preparation, review and application through a local TLS relay and real
Noise admission. It discards the apply reply, waits for independent completion,
then reconnects with the retained grant and observes status without another apply.
Daemon/connector PIDs change while the existing runtime/shell and its state survive;
a fresh runtime uses the updated default. This passed in 36.35 seconds on macOS
26.5.2 / Node 22.21.1, using scripted systemd supervision and an exact local
archive/checksum in place of stage downloading. Native-manager and real-provider
acceptance remain separate.

`combined-update.test.ts` exercises host-control begin/stage/review/apply with an
isolated simulated systemd executable. `native-launchd.test.ts` uses genuine,
uniquely named launchd daemon/runtime/updater jobs; enable it with
`PUDDLE_TEST_RUNTIME_SUPERVISOR=1`. It prepares approval/dispatch records in the test
because production preflight targets the installed daemon label, which this fixture
must never address. The native worker, service replacement, installer and adoption
then run normally. Both tests passed together on macOS 26.5.2 / Node 22.21.1 on
2026-11-04. Cleanup confirmed removed jobs and ended fixture processes. Installed
daemon-label preflight, Linux supervision, historical migration and real providers
remain separate release gates.

The native launchd matrix additionally covers an accepted recovery worker after a
fixture installer delegates runtime selection to the canonical installer but loses
its successful reply. The production recovery path consumes its real process group,
observes that selection without repeating it and completes daemon adoption. Both
ordinary and recovery cases retire the actual updater/recovery registrations through
production retirement functions, deliberately lose successful unload replies and
verify continuation observes absence without another unload. Runtime/shell PIDs,
terminal generation, variable, cwd and background job survive; cleanup confirms all
unique fixture jobs and processes ended. This verifies native registration removal,
not scheduler eligibility or actual reboot, and retains the original fixture-supplied
preflight for the unique daemon label. Real providers and Linux remain separate.
Both native scenarios and all three attached-host regressions passed together in
92.52 seconds; strict test TypeScript, lint and formatting also passed.

`legacy-transition.test.ts` reconstructs the exact schema 28 shipped in v0.3.14
from the retained migrations, pinning their complete version/name/SQL manifest
with SHA256 rather than requiring Git history at test runtime. It runs the
canonical daemon-only installer and current daemon with the production default
runtime backend, a fake provider and a simulated service manager. Both automatic
resume and disabled-auto-resume/manual-resume paths preserve placement ids,
worktrees, account/native references, captured environment, layouts and history.
Missing native references remain interrupted. A second daemon adopts the same
runtime PID without relaunching the provider. Both cases passed on macOS/Node
22.21.1; this proves historical database migration with current execution code,
not live PTY transfer from a released daemon or real provider CLI database sync.

The separate opt-in `historical-first-upgrade.test.ts` starts actual v0.3.14 source
from pinned commit `c33cdeef3a5df58badf73c3dd74cee8dca23bdbe`, using the matching
dependency lock and historical-only shared imports. Current `ensureDaemon` must
preserve the old daemon and shell state when approval is declined, then run the
canonical installer and recover the same placement after approval. Both automatic
and explicit resume produce exactly one runtime; reopening does not reinstall or
resume again. Both variants passed in 34.58 seconds on macOS 26.5.2 / Node 22.21.1
with scripted supervision and complete fixture cleanup. Run it with:

```sh
PUDDLE_TEST_HISTORICAL_UPGRADE=1 node node_modules/vitest/vitest.mjs run \
  packages/daemon/test/updates/continuity/historical-first-upgrade.test.ts
```

The [fixture prerequisites and provenance](../../../packages/daemon/test/helpers/legacy-transition/historical/README.md)
explain its retained-Git-object requirement and explicit limits. This reconstructs
released source; it does not prove byte-identical published packaging, native
supervision, SSH transport, desktop approval rendering or real provider database sync.
The approved first upgrade intentionally ends old daemon-owned shells; process
continuity applies to independent runtimes created after that migration.

Runtime lifetime checks under `test/runtime/lifecycle/lifetime.test.ts` exercise
explicit unsupervised selection, bounded process-group inspection, refusal before
command consumption on a different boot, controller replacement with the same live
shell and SIGHUP handling. Update preflight refuses `host_session`, unknown and
absent lifetime evidence without stopping owners. These checks do not establish
survival of SSH/logout/cgroup teardown.

`test/runtime/attached/lifetime.test.ts` composes the real attached-daemon lease,
SSH transport command handling, installed runtime owner and reconciliation with
sanitised fake SSH and an unavailable-manager seam. It covers a surviving shell
adopted with unchanged PID/generation/state, plus a deterministically reaped owner
resumed exactly once with either auto-resume setting. Interrupted input is never
replayed, and another connection creates no competing owner. Together with the
lifetime checks, all 12 tests passed in 21.86 seconds. The
[fixture notes](../../../packages/daemon/test/helpers/runtime/attached/README.md)
distinguish this from native OpenSSH/PAM/cgroup acceptance; no separate runtime
holding channel or new production termination behaviour is introduced.

Purge tests under `test/host/removal/purge*.test.ts` use controlled boot observations
to verify same-boot refusal, retirement claims, fresh Git review, exact quarantine,
interrupted rename/completion and startup/installer fencing. The CLI stops automatic
continuation after lost/nonzero replies and continues only acknowledged bounded
batches. Actual reboot-to-purge on Linux/macOS, including reinstall and independent
provider descendants, remains manual acceptance; test boot injection is not that
evidence. Confirm the documented control/recovery anchors remain after completion.
`purge-cli-process.test.ts` additionally runs the built CLI and pinned host helper,
with real kernel inspection and an explicitly edited fixture barrier to represent
a previous boot. It deletes 1,100 fixture files across acknowledged batches, keeps
the lock/claim/helper anchors, restores the service/marker and verifies authenticated
fixture readiness plus no duplicate start. Its scripted service manager does not
prove actual fresh daemon database initialisation or a real reboot.

Coordinated removal tests cover public local/SSH dispatch, default retention, explicit
runtime stop consent, refusal of stale impact and blocked stops, remote disablement and
lost disable/unregistration replies. Completion receipts bind a fresh attempt id; an
older receipt cannot complete a newly failed action. Connector tests preserve registration
credentials while disabling all profiles, reject linked/malformed inventory, and fence
startup/re-enablement, including a registration response arriving during removal.
The built CLI/helper fixture removes and reinstalls through fake systemd commands and a
real isolated authenticated readiness endpoint. A separate real runtime/PTY fixture
preserves its PID and shell variable through coordinator removal/restoration, then stops
through fresh explicit review. These establish the integrated paths with deterministic
supervision, not actual Linux/macOS service or native-provider acceptance. Actual
platform purge and native service/reboot collection acceptance remain open.
The integrated removal/startup/update/installation/connector regression run passed
387 tests in 50 files, with one platform-gated file skipped, on macOS 26.5.2 and
Node 22.21.1. Source and strict changed-test typechecks, lint and web/CLI/desktop
builds passed.

Production collection now runs automatically through the existing exclusion and
daemon pause, outside admitted upkeep. The 85 focused checks cover scheduler
coalescing/shutdown, bounded continuation, runtime cross-boot retirement records,
ended updater/recovery service proof, history eviction and conservative per-component
rollback protection despite clock changes. An isolated real owner keeps its PID,
PTY generation and shell variable while an unrelated verified release is deleted.
Both local and encrypted packaged-upgrade fixtures also pass with the scheduler
enabled. These fixtures do not establish native systemd/launchd retirement or an
actual reboot; those remain required platform evidence.

Public install tests cover restoration before the already-installed shortcut, local and
simulated SSH control, passive capability detection, explicit continuation, lost replies,
changed removal ids, refused restoration and repeated install without restarting a ready
daemon. A built pinned helper fixture restores saved definitions through fake systemctl,
then hands off to the existing startup entry. It rejects stale ids and missing continuation
records. Fresh-guard tests cover revoked authority, changed selected releases and bounded
inspection without exporting private sources. Missing, malformed and mismatched restoration
evidence remains blocking. These tests do not establish actual systemd behaviour or retained
provider adoption through a complete public removal/install journey.
The removal, startup, update recovery and installation regression run passed 333 tests
in 41 files, with one platform-gated file skipped. The final focused run passed 32
tests, including both same-release and different-release public install paths. Source
and strict changed-test typechecks, lint, and web/CLI/desktop builds passed on macOS
26.5.2 with Node 22.21.1.

Internal service restoration tests cover unchanged definition bytes, binary publication,
refusal to overwrite existing files/links, exact user paths, authority/source/process
changes, bounded history and stale objects. Lost completion writes and systemd reload/
enable replies resume through observation; failed enablement remains unresolved without
replay. The native launchd case restores its saved plist, clears the removal fence after
verification and starts the unique fake job through the existing startup primitive. The
job gets a new PID while the neighbouring job keeps its original PID. This is service
configuration/startup evidence, not full CLI reinstallation or native-provider adoption.
Actual systemd restoration remains unverified on Linux.
The removal, supervision, startup, update worker/recovery and shared installation run
passed 303 tests in 36 files, with six platform-gated cases skipped. The native case and
final durability checks passed separately, followed by 13 scripted restoration cases
including explicit continuation with a missing journal. Source and strict changed-test
typechecks, lint, formatting and CLI/desktop builds passed on macOS 26.5.2 with Node
22.21.1.
