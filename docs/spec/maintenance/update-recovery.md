# Update journals, verification and recovery

[Back to SPEC](../../../SPEC.md)

Application 25.11 adds explicit local/SSH completion recovery through
`puddle updates [user@host] --operation <id> --recover`. It holds the dispatch and
execution claims, fences the original worker, requires ended-worker evidence,
and uses the shared completion verifier before marking an update complete. It
rechecks the participating authority before committing. An already-complete
operation returns its recorded result. The action does not repeat installation,
stop or start commands and does not restore old application data; incomplete
selection, unavailable adoption and unknown worker lifetime leave recovery pending.
This verification-only command requires a running daemon with protocol 25.11 or newer.

Application 25.12 adds `puddle updates [user@host] --operation <id> --continue`.
With a live daemon it uses private host authority; when authority cannot connect,
the trusted OS/SSH helper invokes the verified staged daemon's pinned recovery worker.
That staged build must support 25.12. The helper passes only the exact operation
revision and returns recorded acceptance, including after a lost worker reply;
neither client path automatically resubmits an uncertain mutation. Repeating an
identical accepted helper request observes its recorded attempt. Acceptance and
worker consumption do not prove liveness or completion: inspect the operation again
to observe its verified result. Status includes bounded recovery metadata only when
requested, preserving older clients. Supporting frontends now expose live recovery
and separate local/SSH offline continuation through the same helpers.

Read-only `puddle updates [user@host] [--operation <id>]` can inspect recorded
status when daemon authority cannot connect. The existing local/SSH bootstrap
helper reads the private bounded operation ledger with shared schema and stage
receipt validation. The CLI labels this as recorded state, without opening SQLite,
starting services, issuing a lease or repeating installation. Cancellation and fresh
adoption verification still require the live control channel. Explicit continuation
uses the separate trusted helper action described above.

The worker also writes a private bounded step journal before activation. Its exact
stop/select/start plan is bound to the operation, dispatch, worker and approval;
each step records durable intent before it may issue a component command. A lost
reply or failed completion write cannot reset that step to unattempted. Subsequent
steps remain distinguishable from attempted work, but a finished entry is not fresh
service health or runtime adoption evidence. Existing journals cannot be restarted
by ordinary execution, and missing older journals grant no replay permission.

Normal updates and internal stopped-daemon recovery share shutdown observation:
verify the original service definition, supervisor shutdown, exact drained checkpoint
and released controller, then retain the controller claim without changing its epoch.
Recovery also fences dispatch/execution, checks ended-worker evidence and recorded
shutdown intent, and validates the candidate against checkpointed database/runtime
support. Authority and lifetime are rechecked after asynchronous probes. This
hand-off issues no service command and opens no application database. Public
continuation reuses this gate before dispatching its independent recovery worker.

The host updater's internal `--dispatch-recovery <revision>` mode now dispatches a
pinned independent worker for an interrupted daemon update. It uses trusted local/SSH
OS access, requires its own immutable release
and retains a bounded private attempt ledger before supervisor dispatch. Repeating
the same requested revision returns its recorded job without another dispatch. The
worker rechecks the original operation and cumulative action journals, proves
its independent service/process group, and records one execution before component
commands. Each accepted attempt fingerprints all previous step intent; a later early
failure cannot erase previously attempted work. Missing or mismatched consumed
journals block continuation. Before daemon startup, recovery retains the original
shutdown checkpoint/controller claim. Unattempted selections use the canonical
installer; attempted selections must already verify. After an attempted daemon
start, recovery requires fresh adoption and unchanged service configuration, keeping
the replacement's controller without another stop/start. Connector startup may run
when unattempted and positively stopped. After an attempted start, a fresh explicit
recovery may accept separate restart evidence only when the unchanged service has no
process, the outgoing PID has ended and private manager inspection confirms
absence. The accepted evidence binds its approved service and selected daemon generation;
execution checks it again before mutations and immediately before startup, including
after a systemd start-limit reset. An observation-only attempt cannot gain restart
permission after dispatch. Healthy replacements are observed without another start;
lost start replies require observation or a new explicit accepted attempt. The worker
rechecks operation/current adoption before
commands and requires fresh completion verification. Maintenance and later recovery
retain exclusion while any recorded worker group may still have descendants.
After confirmed daemon loss, a fresh explicit attempt may authorise another start.
Recovery requires the service to be absent/inactive, systemd failed with no main
process, or an observed idle launchd registration, and acquires the existing controller
claim without minting an epoch. An idle registration is not shutdown proof: explicit
recovery unloads it under that claim and verifies removal before bootstrap. It
reads the current committed SQLite WAL state without migrations, checking the
worker/candidate schema ceilings, checkpointed cursors, current runtime identities
and protocols, and the installed runtime default. Its private accepted restart
evidence binds those observations and is checked again by execution and immediately
before startup. Stale controller flags alone never prove absence. Owners observed
during recovery are retained in the adoption requirements alongside the original
checkpoint; completion must prove all of them through fresh authority. No database
is restored and no selection is repeated. Packaged
crash/start-limit/connector acceptance and stopped/unmanaged
installations remain incomplete; the existing public `--recover` still verifies
completion only.

Before any activation command, the updater confirms its independent service,
requires that it leads its own process group and durably records that group against
the operation, dispatch and worker identities. Commands remain in that group.
Recovery probes the group with signal zero and accepts only confirmed absence;
permission errors and reused groups cannot prove exit. Maintenance release after
worker execution requires that evidence too, in addition to the free execution
claim. A fenced job which never claimed execution cannot run component commands.
The private lifetime record is retained with the worker, without changing any
runtime contract or adding a daemon service.

Application protocol 25.9 adds bounded read-only inspection on the connector
manager's existing exclusive private socket. Fresh nonce-correlated replies expose
only the ready process identity, release/protocols and executable paths. Preflight
corroborates the exact immutable generation and public release metadata, includes
the stable manager identity in approval and compares it again after other probes.
It rechecks runtime inventory synchronously after that final asynchronous probe.
Old managers, unavailable/malformed replies, unpinned paths and offline/ambiguous
installations cannot establish absence or approval. Runtime-default updates do not
need connector inspection. Preflight now also corroborates the live PID with the user supervisor and fingerprints
the existing connector definition through the daemon's shared replacement helpers.
The private worker job carries explicit absent/running connector evidence. Before
stopping the daemon, the worker reinspects the approved connector, stops its exact
service once and waits for service removal/inactivity, process exit and socket
absence. It starts the same definition after daemon selection/start and requires a
fresh manager identity in the selected generation before final daemon adoption
verification. Worker, daemon and connector termination scopes must be separate.
Uncertain stop/start replies retain recovery state without replay. Stopped or
unmanaged connector installations still block daemon activation. Migration-aware
recovery remains a release requirement.
No profile data, remote operation or maintenance permission is added; remote and
runtime protocols remain unchanged.
