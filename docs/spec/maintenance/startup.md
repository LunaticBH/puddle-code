# Service startup, maintenance and shutdown

[Back to SPEC](../../../SPEC.md)

Local/SSH startup of an installed independent-runtime host uses the selected pinned
host updater's trusted `--start-daemon` entry, not the installer. It holds update
coordination/execution and controller claims plus the existing installer lock while
checking selected executables, the supervisor marker and unchanged service definition.
The loaded systemd command must point to the selected daemon wrapper; launchd's plist
must match its exact label and arguments. A loaded launchd job with no PID is observed
through the existing GUI-context and documented list-column checks. Explicit startup
rechecks it and the validated plist under controller/update/installer exclusion, unloads
the exact registration once and verifies its absence. It then bootstraps the validated
plist without trusting or kickstarting the previously loaded definition. A lost unload
reply or changed evidence stops the attempt; a later explicit request can inspect the
unloaded job. Shutdown verification still requires registration removal, since an idle
job can start itself. Systemd failed services require no main process. The helper releases
the controller claim immediately before one start/bootstrap, retaining update/installer exclusion;
normal daemon startup creates the new controller and adopts surviving runtimes.
The helper changes no selector, definition or controller record. Dispatched incomplete
updates require explicit recovery; undispatched preparations do not prevent startup.
Prior completed workers must have ended. SIGINT/SIGTERM/SIGHUP stop helper commands
and release claims/installer exclusion. Installer exclusion now uses the permanent
private regular file `bin/.install-lock`, shared by the shell installer and startup
helper. Its non-blocking OS file lock survives in command descendants and releases
only when all references close, including after SIGKILL; neither owner unlinks the inode.
Linux uses `flock`, and macOS uses the system Perl's `flock` on an inherited descriptor.
Installer staging work lives under `cache/install/`; long-lived nohup launches close
the installer descriptor. Older installers' directory creation refuses this file.
An existing legacy directory lock remains ambiguous and is never removed automatically;
symlinks, hardlinks, non-private files and unexpected contents also refuse acquisition.
Removal/purge must preserve this exclusion alongside runtime references; that wider
lifecycle audit and platform acceptance remain release gates.
Authenticated readiness is shared by launchers, SSH attachment and stopped-host explicit
upgrades. Lost startup replies cause observation without another start or bootstrap
fallback. Different compatible release versions remain valid. Explicit startup and
accepted replacement recovery can clear a systemd `start-limit-hit` result on the exact
stopped unit once, retaining controller exclusion through the reset. They recheck the
unchanged service definition and confirm an inactive successful result before starting;
recovery also revalidates current database/runtime evidence immediately before releasing
the controller. Lost reset replies stop the attempt without starting or retrying. Other
failed results do not trigger a reset. Packaged platform acceptance remains unfinished.
This host-only executable mode adds no REST/WS, remote or runtime protocol change.

Maintenance participants also cover queued runtime controls, asynchronous native-ref
capture/resume repair, marker-file synchronisation and compilation providers. They
reuse host admission: admitted work may finish, new commands fail without queuing,
and shutdown remains irreversible after a pause release. Native observation drainage
finishes ref capture before closing shared-store adoption, preserving work triggered
by the capture callback. A daemon-owned legacy agent cannot use this observation
pause because it lacks a retained independent identity journal. Marker watchers close
and rescan current file contents on release. Compilation retains admitted builds and
coalesces observed eager changes until release; rejected manual runs are never
replayed. Programme admission drains prompt dispatch separately from its result:
accepted independent turns continue, while later runner requests await bounded,
cancellable admission. Releasing the hold sends each waiting request once; shutdown
discards unsent requests, interrupts all runners and preserves accepted independent
turns. Programme cancellation waits for admission too. Notebook admission drains
startup through request dispatch, retaining submitted cells and idle kernel state
in the interruption inventory; new execution and kernel controls fail during the
hold. Production final inspection drains clients, upkeep and log retention first;
then programmes, compilation, catalogue and marker watchers; then launches; then
native observations, runtime controls and notebook dispatch; then notification and
service cleanup; finally discovery followed by reconciliation. Owner connections
remain open throughout. Release restores those participants in reverse order and
refreshes account observations. Log retention abandons an in-flight temporary copy
before replacing its original file, and shutdown cannot reopen retention. Long admitted
compilation or programme startup can still exceed the bounded pause deadline,
causing pre-dispatch rejection and release without cancelling that work.

HTTP and WebSocket lifecycle commands share client admission. A daemon update pause
refuses new commands while allowing existing terminal output/status delivery and
version inspection. The frontend groups identical WebSocket errors into one notification.
Shutdown closes admission irreversibly, fences delayed local
PTY launches and waits for admitted handlers before closing terminal state and
SQLite. Admission drainage is distinct from the accepted update's shutdown
checkpoint, which records ownership and committed cursors before controller release.
If runtime connection drainage fails, shutdown retains SQLite and controller
ownership until process exit; a deadline does not establish that callbacks stopped.
The internal shutdown path can now accept an exact already-dispatched daemon update
reference. Signal-driven shutdown also selects that reference from an accepted
private worker record addressed to its exact PID and controller id/epoch. A later
controller cannot reuse the instruction; missing, damaged or mismatched job evidence
leaves ordinary shutdown available without an update checkpoint.
After all writers and runtime discovery drain, it flushes the SQLite WAL
and writes a private checkpoint under `updates/checkpoints/<operation>.json` before
releasing controller ownership. It records the outgoing controller, both schema
counters (`schema_version` and `fork_schema_version`), exact runtime launch identities, pinned builds and committed event cursors, including
owners which ended during drainage. The record is bounded to 4,096 owners and 8 MiB,
contains no provider environment or credentials, and cannot overwrite an existing
checkpoint. Invalidated dispatch or failed persistence leaves shutdown incomplete
and retains the controller and database. This supplies shutdown evidence only;
replacement adoption requires separate verification. Application protocol 25.8 adds an optional
fresh nonce to exact-operation private status requests. The replacement coordinator
can publish a private adoption receipt only for an executing or recovery-required
operation with a recorded worker identity, its exact
staged generation/Node/entry point and a newer controller epoch. Every checkpointed
owner must retain its launch identity/build and committed cursor, with settled
authenticated placement binding or a confirmed final exit; interrupted or unknown
ownership cannot prove success. Failed observations do not refresh old receipts.
Publication flushes SQLite first; compatible readers ignore additive metadata
while the checkpoint digest still covers all stored fields.
The shared completion verifier under `updates/verification/` checks the exact
nonce/checkpoint/stage, live controller
and daemon port/PID records, a new private host lease and a bounded authenticated
HTTP version response. It also corroborates the replacement daemon's service and
unchanged configuration, freshly inspects the approved absent/running connector,
and rechecks selected generations, operation revision and controller after asynchronous
probes. The worker uses this same verifier after activation. Recovery-phase inspection
can produce fresh evidence without repeating installation or service mutations, but
does not itself resolve the operation or authorise another dispatch. The explicit
25.11 recovery action adds worker-lifetime exclusion and the final authorised
transition. Explicit continuation handles supported incomplete installations,
including through the trusted local/SSH helper when the daemon is stopped. Lost
replies remain observation-only. Relay maintenance uses its separate host-approved
device authority and does not expose offline continuation.
