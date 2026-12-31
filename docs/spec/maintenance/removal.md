# Host removal and service restoration

[Back to SPEC](../../../SPEC.md)

The internal host removal runtime phase now lives in `host/removal/`. Its offline
controller acquires update, controller and installation exclusion before opening the
existing application database, requires the current schema without migration, and
reuses runtime discovery, reconciliation and serial controls. Unknown on-disk owners
and unfinished updates prevent a complete review. The bounded review lists exact
runtime/placement identities, live terminals and pinned releases. Explicit retention
leaves processes and files intact; explicit stop rechecks impact inside each control
queue and uses durable stop intent. A recorded uncertain stop is never resent by this
path. Changed native refs, terminal generations, owners or releases require fresh
review; output acknowledgements and resize do not. All admitted inspection/control
work drains before releasing ownership. An outer removal guard can retain update and
installation exclusion across service shutdown, the offline runtime phase and final
file handling. Child commands inherit the installation descriptor; releasing the guard
while it still owns the controller is refused. The configured home spelling is preserved
for installed executable arguments, with canonical location checks for guard reuse.
Internal service teardown reviews owned bounded definitions and exact supervisor/process
identity, reuses the update shutdown checks, and observes a lost stop reply without
repeating it. Definitions remain available until shutdown is confirmed. Unregistration
requires controller ownership, unchanged definitions and stopped-process evidence;
systemd disable/reset/reload and final manager-backed absence must be confirmed.
The internal service phase now records a bounded private journal under
`installation/removal/services.json`, pinning the selected release, reviewed services
and original definition bytes. It shares the updater's durable serial action writer:
intent is persisted before dispatch, completion after observation, and a started action
cannot be dispatched again by reopening the journal. Explicit observation can complete
a consumed stop or unregistration only from fresh service/process/definition evidence.
New plans record systemd disablement, failed-state reset, definition deletion and
manager reload independently; launchd deletion follows its recorded unload. Explicit
continuation verifies consumed steps and dispatches only still-planned steps. Deletion
checks the bounded original bytes, ownership and inode immediately before unlinking
and syncs the service directory. After deletion, systemd may need a reload while the
unit is still known but inactive; this is admitted only at that boundary, and final
completion still requires fresh manager-backed absence. Older coarse plans remain
readable and observation-only after their unregistration intent has been consumed.
Missing or malformed journals are never recreated by continuation. Original definitions
may contain environment values and remain private host data. These records support
future removal/reinstallation orchestration; they do not themselves disable remote
registrations, decide runtime disposition or restore an installation.
An active removal record fences direct daemon startup before authority/database access,
selected-service startup, update ledger mutations and the embedded installer. Passive
update inspection remains available. Missing selectors cannot turn a removal-only host
into a legacy bootstrap candidate. Malformed or linked active records remain blocking;
unavailable inspection is never permission to start or overwrite the installation.
An unattempted service plan can be cancelled under removal exclusion: every action must
still be planned, then a same-directory rename retains one private cancelled review and
clears the active fence. Old operation objects cannot cancel a later plan. Once any
intent has been recorded, explicit recovery is required; complete service unregistration
also retains the fence until explicit configuration restoration completes. This does not terminate
the already-running daemon or independently hosted runtimes during review/cancellation.
The internal restoration phase under `host/removal/restoration/` requires completed
service removal, the same selected release and retained controller/update/installer
exclusion. It publishes the original definition bytes into their exact user service
paths without overwriting an existing file or link. Publication and subsequent recovery
observation sync both file and directory. Systemd reload and enable steps share the durable
action writer; consumed commands are observed, never replayed. Explicit continuation
requires the existing exact restoration journal, never a newly created substitute after
missing evidence. Enabling omits `--now`; the service stays stopped. Changed definitions,
unknown shutdown, revoked authority or
unconfirmed enablement keep the removal fence. After fresh configuration/stopped-service
checks, a same-directory hand-off retains the completed removal record and clears that
fence for ordinary selected startup. Restoration history is bounded to the current and
previous action records plus the latest restored review. This phase never starts a
runtime, changes a selector, restores application data or re-enables remote registrations.
`puddle install daemon` now checks passive selected-release capabilities before its
already-installed shortcut. Supporting application 25.18 helpers expose only bounded
recorded state and an exact removal id over trusted OS/SSH execution. An incomplete
removal refuses installation; completed removal can restore its saved configuration,
and an existing restoration journal requires explicit continuation. The helper pins its
own Node/entry/selected release and retains update/controller/installer exclusion.
After an uncertain reply the CLI observes the exact hand-off without repeating dispatch,
then reuses authenticated readiness or ordinary selected-service startup. Repeated install
does not restart an already-connected daemon. A different explicitly requested release
follows the existing update coordinator after restoration. No private definitions leave
the host, no remote grants are added and no runtime restart is dispatched by restoration.
End-to-end retained-runtime adoption and actual Linux restoration acceptance remain
required before this is a complete reinstallation flow.
