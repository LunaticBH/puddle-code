# Host control, frontend updates and remote maintenance

[Back to SPEC](../../../SPEC.md)

Application protocol 25.7 adds bounded, correlated maintenance requests to the
existing private host-control connection. The original begin/stage/inspect/apply/
cancel/status requests require a live host-wide local/SSH lease and never renew
authority. Separately granted remote maintenance uses the bounded application 26.0
bridge described below. The daemon coordinator serialises mutations, coalesces competing
preparations and corroborates stage receipts against host files. The winning CLI
caller stages through the existing transport and embedded installer. Runtime-default
apply repeats inspection, matches exact approval evidence and rechecks authority
before consuming dispatch. The coordinator's daemon path additionally drains an
ordered pause before reinspection and passes exact outgoing controller/service
evidence into the private worker job. Rejected attempts release the pause; accepted
or uncertain dispatch retains it until shutdown or a terminal/recovery-fenced
operation with no executing worker. The launcher pause lets admitted launches finish
before pausing discovery/reconciliation. Production uses this composition after boot
reconciliation and auto-resume finish; there is no user-selectable switch. Accepted
work survives caller loss; reconnect only observes it. Supported supervised daemon
updates can now dispatch through private host control. Runtime and ordinary daemon
install/upgrade commands consume this coordinator, sharing staging, review, exact
interruption approval and bounded observation after lost apply responses. Declining
interruption leaves the staged operation available; changed authority or impact
prevents dispatch. An unavailable modern host or failed inspection cannot fall back
to the legacy installer. First installs and legacy transitions retain the embedded
bootstrap. Launchers start the selected installed daemon service before considering
an update, and approved legacy handshake updates use the shared upgrade entry.
Frontend routes and impact approval UI share the coordinator. `puddle updates`
inspects durable operation state and supports exact pre-dispatch cancellation.
Ordinary connector permission remains unchanged; the separately granted remote
maintenance bridge is described below.

Application 25.13 adds `GET/POST /frontend/updates` to local, SSH and development
frontends, using `cli/src/lib/host/updates/frontend.ts` and the existing host update
coordinator. GET reports live availability, daemon version, supported recovery and
interruption actions and bounded operation state. POST separately prepares exact
daemon/runtime releases, inspects impact, applies matching approval, cancels or
requests supported live recovery. It accepts no host selection, paths, tarballs,
receipts or arbitrary commands; the frontend supplies its own protocol. Preparation
uses the existing staging helper without activation. Replies omit stage receipts,
worker identities and private blocker target paths. Each mutation uses an existing
host-control client on a separate cancellable channel, tied to the original frontend
lease and authenticated browser request. Closing/revoking either before dispatch
closes the child lease; other windows retain their connection and accepted host
operations remain durable. Reads remain available during preparation; mutations
are serialised per frontend and coalesced by the host coordinator. Lost replies
never trigger mutation replay or offline fallback. Older compatible hosts advertise only
their supported actions. Application 25.16 adds labelled recorded status when the
daemon connection is unavailable, reusing the trusted local/SSH helper's bounded
ledger reader. The frontend retains exact browser authority checks and discards
responses after cancellation or a connection change. Settings distinguishes the
last connected daemon version and timestamped recorded operation from current
service health or adoption proof. Live mutation capabilities remain disabled while
disconnected; explicit offline continuation is described below.

Application 25.17 adds explicit **Continue recovery on host** for a recorded,
dispatched unfinished operation with a supporting staged daemon. The frontend sends
only its exact id/revision through the selected trusted local/SSH helper; the existing
browser authority and Origin boundary remains required. The helper uses the existing
private request/reply envelope over an open input channel, and the pinned dispatcher
checks that participation before recording recovery acceptance. Browser cancellation,
helper interruption, channel closure or frontend reconnection revokes pending dispatch.
Accepted recovery retains its independent worker and never creates or renews a browser
lease. Lost replies cause inspection only; identical accepted requests return recorded
acceptance without another dispatch. A staged build before 25.17 cannot use this mode
and still requires explicit CLI recovery. Recorded state remains distinct from live
service health/adoption. The reconstructed v0.3.14 first-upgrade fixture now covers
declined/approved launcher consent and automatic/manual resume. Native desktop
approval and remaining packaged platform recovery acceptance are still required.
This offline path adds no remote maintenance scope; runtime protocol remains 1.0.

Application 25.14 adds optional `include_catalogue` to private update status and
an optional catalogue in frontend status. `updates/catalogue/` reads bounded committed
runtime bindings and existing connections to group running, starting and unavailable
builds, reports the selected runtime default and running daemon version, and marks
truncated/failed inventory. It never scans native conversations, contacts every owner,
or substitutes these counts for update preflight/adoption proof. No runtime ids,
profile data, paths or process details leave this presentation boundary.

The first catalogue read starts one host-owned latest-stable release poller, using
the desktop's 30-minute cadence and a bounded shared GitHub lookup. Attempts and the
last successful result persist under `updates/release-check.json`; daemon replacement
honours the remaining cadence and network failures retain timestamped last-known
information. Persistence failures preserve in-memory discovery and do not block
connections. Shutdown aborts outstanding lookup and ignores late replies. Published
host archives embed their release repository, with a host environment override for
development; unconfigured builds perform no lookup. Only the matching host archive
plus SHA256SUMS establishes asset availability, not download/integrity completion.
Discovery never stages, changes a pin, activates or restarts anything. Frontend
preparation obtains its repository through private host status and reuses the normal
installer; the browser cannot provide a repository or tarball. Host-wide status
subscribers receive `host-updates-changed` after discovery changes and update controls;
ordinary profile-scoped viewers receive neither the event nor private catalogue access. CLI,
desktop and host share latest-release parsing and stable version comparison.
Recorded status and explicit offline continuation are available to supporting
local/SSH frontends; native platform and real-provider acceptance remain unfinished.
The catalogue addition did not change the remote or runtime protocols.

Settings → Host displays this inventory and release history, prepares selected components,
and separates impact review from explicit apply. Interruption approval names the affected
daemon-owned work and carries its exact fingerprint; stale operation revisions require
another review. Accepted operations remain observable after closing Settings, and supported
live verification/continuation actions are explicit. One shared query serves these controls
and shell offers. Host invalidations/reconnection refresh reads only; mutations neither
retry nor wait in an offline queue. Each window offers each host/component/release once,
retaining dismissal across React remounts and reconnects. Offers open Host settings and
never activate software. Compatible frontend/daemon release skew remains supported.
Daemon-update preflight rejects ordinary or huddle runtimes reporting pending state
or journal persistence before dispatch; runtime-default selection still leaves existing
owners alone. Live status with `include_recovery` can return the existing bounded
blocked `review` for an unfinished daemon takeover: `can_apply: false`, null fingerprint,
no interruption approval, and no daemon-owned interruption counts. Blockers identify
unsaved, unavailable, unsettled or changed runtimes, changed daemon release identity,
or unavailable takeover evidence. Private CLI output retains runtime targets; frontend
and remote projections retain only codes and truncation counts. Recorded/offline reads
do not manufacture live diagnostics. The panel uses the current status review rather
than an earlier action's review, and explains verification versus continuation.

The adoption writer uses the same checks for diagnostics and nonce-bound proof. A
diagnostic read writes no receipt, does not checkpoint SQLite, and never establishes
completion. A failed nonce observation returns a blocked review so supporting workers
report the underlying check instead of a missing proof file; older workers retain their
conservative behaviour. Only fixed diagnostic text may enter the operation message.
CLI recovery failures can issue one status read for details, never another mutation.
Neither recovery action repairs or restarts a degraded session. Stop/resume remains a
separate explicit interruption through existing session controls; no check or claim is
bypassed to finish an update.

Remote browsers require an explicit host-approved maintenance grant, separate
from pairing. Application 26.0/remote 5 carries the exact admitted Noise device,
host registration and grant identity on a manually participating private control
lease. The daemon independently checks private host state on admission and every
maintenance authority check; revocation invalidates that lease permanently.
Local/SSH Settings grants or revokes this permission. Existing paired devices
receive none, and remote administration cannot grant it to itself.

The connector's bounded `/api/host/updates` bridge uses private host control,
avoiding a request waiting on its own API admission pause. Ordinary profile HTTP
and WebSocket permissions remain unchanged, including direct HTTP denial of that
path. Host-owned preparation reuses the canonical installer and winning-caller
staging sequence; inspection, interruption approval, activation and online recovery
reuse the coordinator. Browser input contains no executable path, repository,
stage receipt or identity. Remote results remove private evidence, blocker paths,
free-form operation messages and repository configuration, retaining aggregate
component versions and interruption counts. Offline continuation remains local/SSH.
Dedicated child control channels close on cancellation, parent loss or revocation;
only explicit browser participation renews them. Accepted updates survive connection
loss and reconnect is observation-only. Remote windows poll status every 60 seconds
and on reconnect/open for release offers; local windows retain host invalidations.
Their feature gates compare the fixed introduction version separately from the
current application major, so resetting the minor in a later compatible major
does not hide existing controls. Unknown or incompatible hosts remain refused.
The session menu's Runtime inspector (25.15, local/SSH) shows its current build,
installed default and live agent/shell tabs. Restart requires explicit acknowledgement
that shell jobs and process state are lost and extra shells close. An opaque review
fingerprint binds the current runtime, placement, exact native ref, terminal generations
and selected immutable release. The existing control queue re-inspects before stop;
normal resume follows only confirmed clean exit, with authority and selection checked
again before launch intent. Unknown conversations, unavailable owners, unsaved history
or changed reviews refuse restart. Software installation never invokes this action.
Runtime inspection/restart remains local/SSH-only. Granted remote host-software
updates do not confer permission to restart an existing runtime.

Application 25.10 adds exact interruption consent to private local/SSH update
control. When other checks pass but daemon-owned work would stop, a supporting
client receives a separate interruption fingerprint with affected counts; ordinary
`can_apply` remains false. Apply must explicitly repeat that fingerprint as
interruption approval, matching the release and impact inspected again under the
maintenance hold. Missing consent retains the stage for confirmation, changed
evidence invalidates approval, and the worker persists matching consent before
dispatch. Clients below 25.10 retain the blocked response without extra fields;
new clients never send interruption approval to an older host. This adds no lease
authority or remote permission. Frontend impact review now repeats this exact
fingerprint only after explicit interruption approval.
