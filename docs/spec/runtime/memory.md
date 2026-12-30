# Release notes, memory limits and terminal admission

[Back to SPEC](../../../SPEC.md)

Frontend, daemon and runtime installations show
the corresponding component sections of the release notes in a read-only Markdown
preview. Release content ships with the software: the frontend embeds its exact
release, and authenticated `GET /api/release-notes` returns the running daemon and
selected runtime's bounded documents. No release-service request is needed to read
them. Missing older documents are omitted rather than borrowed from another build.
The remote read-only allowlist carries the same public content without granting
maintenance authority. Presentation remembers rendered component/version notes per
browser and host, merges matching releases and serialises different releases;
staged targets never count as installed software.

Managed runtime memory has one durable host ceiling, initialised to a quarter of
physical memory (or a lower reported process constraint), capped at 8 GiB. Its
private sealed ledger survives daemon replacement and retains the original
capacity. Persisted identity binds the inode, ledger instance and capacity; the
seal and ledger must reside on the same current device. Device numbers may change
across reboot, so each open pins the current device for subsequent checks rather
than comparing it with the historical seal's device number. Opening never rewrites
the seal or discards grants. Launch admission can yield for up to five seconds on
SQLite writer contention, reopening the sealed ledger and proving the same launch
has no grant before retrying. Existing grants and definitive exhaustion still refuse
admission; authority is rechecked before dispatch. Launch admission reserves essential state before dispatch; each owner
shares its cached grant across terminal history/screens, checkpoint work, transport
and provider bridge buffers. Idle spare returns use bounded retries. New launches
can be refused without stopping existing runtimes. Exact retirement reclaims a
grant only after its process-memory claim is free and its launch is durably fenced;
graceful execution shutdown alone cannot release that claim. These limits account
for Puddle-managed capacity, not native-agent allocations, total process RSS or a
physical filesystem quota.

Snapshot restoration opens and validates a saved file before reserving its read
workspace; a new terminal with no saved file needs no restore reservation. Initial huddle source reads, already
charged parser work and snapshot waiters can yield for up to five seconds while a
grant change remains unresolved, rechecking local capacity and the same durable
grant before spending. Definitive exhaustion still refuses admission. This neither
replays terminal input nor expands the existing work queues or memory limits.

Concurrent canonical-screen readers share one pending serialisation only at the
same ordered input boundary. Each reader retains its own bounded metadata
admission and transfers ownership within the existing snapshot work allowance.
Queued output or geometry changes require a separate capture; repeated requests
for the same queued geometry do not add parser work. Captures retain no ANSI
cache after hand-off. Periodic persistence, fsync and shutdown flushing retain
their existing cadence and capacity checks.

Canonical headless screens reuse retained metadata for identical anonymous OSC 8
hyperlink targets within the same buffer. Repainting a link on an existing line does not allocate a new
entry; links on additional lines still require bounded marker admission. Explicit
OSC 8 identities remain separate, and xterm's marker disposal retires entries when
their last line leaves history. This prevents repeated agent redraws from exhausting
the hyperlink-entry limit and permanently disabling attach snapshots without
raising the existing link, marker or byte limits.

Runtime owners admit canonical viewport and initial parser-action capacity before
creating a native PTY, then await restore and requested geometry. A refusal prevents
the new terminal from starting with a canonical-screen gap. Preparations coalesce
per terminal, are bounded to 32 metadata entries and are cancelled by release,
forgetting or shutdown. Owners fence competing launches of the same terminal and
recheck the exact controller, socket and placement after preparation, immediately
before native dispatch. Failed dispatch releases the unused prepared screen after
queued work settles. Legacy synchronous PTY interfaces remain for their existing
callers; they are not the independent runtime launch path.

The Codex native bridge pauses unsent traffic when its shared allowance is
unavailable, preserving the native CLI and sidecar. Raw fragments, parsed metadata
and deferred forwards retain their charges through delivery; control-frame replies
own only their small copied payloads. Native messages retain their existing 100 MiB
ceiling independently of runtime IPC traversal limits. Scripted turns separately
admit retained early events and bound diagnostic/turn identifiers. Accepted writes
are never replayed, and uncertain lifecycle delivery disables full synchronisation
and scripted control rather than inventing a successful observation.
