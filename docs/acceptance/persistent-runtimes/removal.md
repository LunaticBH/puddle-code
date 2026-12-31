# Removal, restoration and service startup

[Back to persistent runtimes](README.md)

Removal fencing tests cover absent storage without creating state, malformed records,
dangling links and shared/linked parent directories. Direct daemon startup refuses before
authority creation or database access; selected startup refuses before supervisor probes
and rechecks after asynchronous inspection. Update writes refuse active removal while
read-only status remains usable. Cancellation requires an entirely unattempted plan,
retains the latest private review, changes no service/process and cannot cancel a later
operation through a stale object. Real embedded-installer tests refuse daemon and runtime
installation while preserving selectors/releases, then allow installation after the active
record is retired. A removal-only host still blocks legacy bootstrap. These checks do not
complete the CLI removal/reinstallation workflow or permit purge.
The shared/daemon/CLI removal, startup, update-operation and host-installation regression
run passed 207 tests in 20 files, with one native test skipped. The isolated native
launchd removal/recovery case passed separately. Source and strict changed-test
typechecks, lint, formatting and CLI/desktop builds passed on macOS 26.5.2 with Node
22.21.1. Both shells were rebuilt to embed the changed installer.

The recorded removal service phase shares the updater's durable action writer. Tests
cover storage failure before/after intent and completion, new-guard continuation,
lost systemd reload after source deletion, changed source/selector/authority, malformed
records and retained private definition bytes. An unstarted action can continue under
the same recorded review; a started action is inspection-only. A recreated definition
prevents historical unregistration from being accepted as current absence.
The native launchd removal case now also loses the completion write after a lost
bootout reply, releases/reacquires exclusion, confirms the stop without replay and
unregisters the selected service. Its neighbouring PID, pinned release and original
definition record survive. The native and scripted operation tests passed 12 cases on
macOS 26.5.2 with Node 22.21.1. These are internal service-phase checks; complete CLI
uninstall/reinstall, later-startup fencing, connector disable and purge remain open.
The broader removal, supervision, update worker/recovery and shared installation
regression run passed 257 tests in 31 files, with six platform-gated cases skipped.
Source and strict changed-test typechecks, lint, formatting and CLI/desktop builds passed.

Internal service removal has scripted systemd/launchd coverage for retained update and
installation exclusion, required controller ownership, stale definitions, authority loss,
lost stop/disable replies and unconfirmed manager absence. The outer guard remains held
after offline runtime handling, including a failed review, and rejects another home.
The native launchd removal fixture uses unique labels and a sanitised sleep process;
it verifies ended selected PID after a lost bootout reply, retained definition before
unregistration, confirmed registration absence afterwards, and the same neighbouring PID.
Cleanup proves both jobs absent and processes ended before deleting fixture files.
Run it with `PUDDLE_TEST_RUNTIME_SUPERVISOR=1` and
`packages/daemon/test/host/removal/services-live.test.ts`. The focused removal/stopped
suite passed 49 tests on macOS 26.5.2 with Node 22.21.1, including that native case.
The broader removal, supervision, startup, installation, runtime lifecycle and update
recovery run passed 268 tests in 34 files, with nine platform-gated cases skipped.
The final native removal case passed separately. Source and strict changed-test
typechecks, lint, formatting and CLI/desktop builds also passed.
These checks do not complete CLI removal, connector disable, durable removal/reinstall,
orphan proof, release collection or purge; Linux teardown still needs native acceptance.

The internal removal runtime phase has isolated process coverage with two real fake-owner
processes and an extra shell. Retention preserves PIDs, shell variables and launch files;
a changed shell inventory refuses stale approval before stop intent. Cancelled offline
maintenance detaches without stopping owners. The offline controller holds existing
update/controller/installer claims, adopts the same owners, explicitly stops the reviewed
inventory through normal controls/reconciliation and preserves its records. Repeated
reviews never replay a recorded uncertain stop. Unit coverage includes changed native
refs/generations/releases, unresolved persistence, authority loss, bounded concurrency,
drainage and unknown runtime records. Database fixtures reject missing, linked, older
and newer storage without applying migrations; owned legacy-readable files remain valid
under the private home. Healthy snapshot saves no longer falsely latch an unsaved flag.
These are internal runtime-disposition checks, not complete CLI uninstall, supervisor
teardown, orphan recovery, reference-aware release collection or purge acceptance.
The removal, runtime controller/state, database and restart-recovery regression run
passed 182 tests in 34 files. Source and strict changed-test typechecks, lint,
formatting and CLI/desktop builds passed on macOS with Node 22.21.1.

Runtime registration cleanup now uses fresh supervisor absence evidence after successful
unregister commands and when a historical removed record is encountered. Tests reject
loaded/active units, missing or duplicate properties, live PIDs, pending reloads,
unavailable managers and another user's launchd target. The real database queue remains
pending after an unconfirmed unload and a replacement cleanup instance completes it only
after observing absence, without repeating the completed unload. The isolated native
launchd runtime/controller fixture passed, including live shell continuity, explicit
runtime stop, a lost bootout reply and repeated removal inspection. These checks do not
establish orphan-descendant termination, Linux service removal, complete uninstall/purge
or reference-aware release collection.
The affected host supervision/startup, runtime lifecycle and update/recovery regressions
passed 258 tests in 37 files, with eight native cases skipped in that run. The native
launchd runtime/controller case passed separately with its explicit fixture flag enabled;
final fixture cleanup verifies both job registrations are absent and retains its home,
IPC directory and executable bundle if cleanup cannot be established. Source and strict
changed-test typechecks, lint, formatting and CLI/desktop builds passed.

Installation exclusion now has real process tests for the shell installer and Node
startup helper sharing the same permanent regular lock file. The installer SIGKILL
test leaves its smoke child running, rejects a competing install and admits a fresh
attempt only after the child exits, preserving the inode. The built startup entry also
survives a lost parent through its command's retained descriptor: after helper SIGKILL,
exclusion remains until that command exits, with no daemon-start replay. Command-runner tests retain
the lock after the parent's descriptor closes. Legacy directories, symlinks, hardlinks,
non-private files and unexpected contents refuse acquisition without replacement.
These tests run against macOS's native flock through system Perl. Linux flock and
removal/purge coordination still need acceptance; a legacy directory without process-owner evidence is not
treated as a modern crashed owner. Interrupted staging directories remain for later
reference-aware collection.
The installation/startup, bounded command runner, update/recovery worker and CLI
installation regression run passed 234 tests in 27 files. Source and strict
changed-test typechecks, lint, formatting, shell syntax and CLI/desktop builds passed.

Loaded-idle launchd startup/recovery shares documented GUI-context/list-column inspection
with running-service checks. Idle is not shutdown proof; tests verify that controller
exclusion and durable recovery start intent remain held through exact registration unload.
Lost replies, a process appearing before unload, changed plist bytes and a newer database
schema prevent bootstrap. Two real, uniquely named provider-free launchd jobs passed on
macOS 26.5.2: the loaded command intentionally differs from the subsequently validated
plist, and a lost unload reply is followed by a new explicit inspection/start. Both prove
that only the validated replacement runs, custom environment survives and the plist is
unchanged; each confirms registration/process exit before fixture removal. These checks
do not establish packaged daemon upgrades or native-provider continuity.
The affected supervision/preflight/update/recovery regression run passed 222 tests in
29 files, skipping five native supervisor cases. The two new native cases and four
transactional launchd cases also passed in a separate enabled run. Source and strict
changed-test typechecks, lint, formatting and CLI/desktop builds passed.

Connector recovery fixtures use real operation/attempt journals and controller claims,
with simulated supervisor and daemon/connector inspection results. They cover inactive,
failed and rate-limited connector starts, exact request deduplication, consumed attempts,
healthy replacements before dispatch/execution and unchanged daemon controller identity.
Live services/outgoing PIDs, present or unavailable managers, changed definitions and
changed authority/selection block mutation. A manager appearing during rate-limit reset
prevents start; a lost start reply leaves recovery required until observation or another
explicit accepted attempt. An observation-only job cannot restart a connector that dies
after acceptance. Actual connector supervision and packaged upgrade acceptance remain
separate release gates.
The host supervision/update/recovery and shared installation regression run passed
220 tests in 29 files, with three native supervisor tests skipped. Source and strict
changed-test typechecks, lint, formatting and CLI/desktop builds passed.

Disconnected frontend continuation (25.17) uses the existing helper/dispatcher rather
than retrying live recovery. Built local and simulated-SSH helper fixtures use private
temporary homes, sanitised subprocess environments and a deterministic dispatcher
that shares production input-lifetime handling. They cover cancellation during helper
staging and pending dispatch, lost replies after acceptance, exact-request deduplication
and rejection of older staged metadata. The real recovery coordinator separately
verifies that input closure before acceptance records no job or supervisor mutation,
while closure after acceptance finishes its fixed independent-service dispatch.
The HTTP logout fixture revokes pending offline participation; protocol tests reject
duplicate, malformed and oversized helper input. Reconnection and incompatible live
authority cannot enter the offline path. These are composition tests with fake service
outcomes, not packaged systemd/launchd or real-provider upgrade acceptance.
The focused suites, Chromium flow, source/changed-test typechecks, lint/formatting
and web/CLI/desktop builds passed on macOS with Node 22.21.1.

Recorded frontend inspection (25.16) now has isolated tests for reads without a daemon
or SQLite database, exact historical operation selection, corrupt ledgers, cancellation,
browser revocation and reconnection races. The HTTP fixture preserves browser access
checks while disconnected and refuses implicit live recovery. A built helper test uses the
existing fake SSH executable with sanitised client/target homes, reads the actual ledger
and verifies that no daemon connection or service start is attempted. These checks do
not establish offline continuation or real SSH/service upgrade acceptance.

Selected-runtime restart (25.15) reuses the existing lifecycle fixtures. The real
isolated daemon/owners reject a stale review after another shell appears, require
explicit fresh approval, close the old runtime, and launch only the selected
replacement from an installed 0.4.1 tree. A neighbouring 0.4.0 runtime retains its
recorded PID and build. Reusing the consumed review cannot stop that replacement.
The fake-agent fixture resumes the exact post-switch native ref without adding an
onboarding prompt. These run with sanitised temporary homes and deterministic fake
supervision; they are not installed systemd/launchd or native-provider acceptance.

Additional tests bind review to immutable release paths even when versions match,
reject unknown conversations/pending persistence, and prevent replacement after
authority, selector or archive changes. Profile leases cannot reach the new routes.
An isolated Chromium rendering of the real Runtime dialogue showed the running and
target builds, main agent and extra shell, and the process-state warning; an aborted
restart response refreshed to the replacement without repeating its POST. The normal
session menu is capability-detected at application 25.15; remote integration is pending.
Focused lifecycle, approval, authority, launch and programme regressions passed, as
did source/strict changed-test typechecks, lint, formatting and web/CLI/desktop builds.
The agent fixture waits for its persisted startup checkpoint using inspection reads;
it never repeats the restart mutation to work around startup timing.

Frontend UI checks cover independent component release comparison, window-lifetime
offer deduplication, exact operation/revision approval, supported interruption consent,
live recovery controls and exclusion from relay transports. Query tests use the real
query/mutation cache to prove that an offline/lost apply reply cannot inherit retries
or queue a later write, while status refresh observes the committed operation.

After building web assets, run `node packages/web/test/host-updates/browser.mjs` with
Playwright Chromium installed. This temporary loopback fixture mounts the real controls
and toasts with simulated host replies; it starts no daemon, agent or installed service.
It verifies dismissal, a fresh window/release, closing Settings during preparation,
exact interruption approval and lost apply replies without duplicate mutation. It also
checks recorded offline progress/completion, explicit continuation with a lost reply,
and returns to live status through the
authenticated fixture WebSocket. Optional `PUDDLE_HOST_UPDATE_SCREENSHOT` saves the
review and `PUDDLE_HOST_UPDATE_OFFLINE_SCREENSHOT` saves recorded status. This passed on
macOS with Node 22.21.1; it proves browser behaviour, not supervisor/provider continuity.
Legacy frontend transition and relay maintenance still require implementation and their
own acceptance. Offline continuation still needs packaged platform acceptance.
The focused UI/WS suites passed 18 tests; source and strict changed-test typechecks,
lint, formatting and token/contrast checks passed. Web, CLI and desktop builds passed.
