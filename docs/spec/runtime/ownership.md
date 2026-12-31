# Runtime ownership, release archives and dispatch

[Back to SPEC](../../../SPEC.md)

Puddle uses
one independent `puddler` process per live runtime and frontend-managed host
updates. The production implementation under daemon `runtime/` provides the
independent `puddler` entry point, private bounded IPC, process-lifetime ownership
claims, controller fencing, single-use launches, terminal ownership and retained
exit records. A bounded private event journal retains terminal creation/exits
through controller outages; paginated replay and acknowledgement follow the
daemon's committed observation cursor. Asynchronous persistence retries never
block PTY drainage, and overflow reports incomplete history. Agent runtime
launches own adapter resources, a bounded nonce-only hook endpoint, native
conversation claims and exact lifecycle observations independently of controller
connections. Provider-specific flags/parsers remain in the existing adapters;
their live context requires only the account's configuration directory. Runtime
protocol 1.0 is independent of the application and remote protocols; its schemas
and versioning rules live in shared `runtime/` and `RUNTIME_PROTOCOL.md`.

Implementation lives in `packages/daemon/src/runtime/`: `index.ts` and `host.ts`
compose the owner, while `ownership/`, `transport/`, `execution/`, `state/`,
`controller/` and `lifecycle/` group their supporting responsibilities. Tests use
the corresponding groups under `test/runtime/`, with shared fixtures in
`test/helpers/`. The executable entry point stays stable and consumers import
implementation modules directly.

Host release archives now also contain `puddler`, `daemon/puddler.mjs` and plain
`RUNTIME_PROTOCOL` metadata. Both host entry points share the archive's pinned Node
and native modules, the common release `VERSION`, and one bundle configuration.
`puddler --version` reports its build and private runtime protocol without starting
an owner. Release CI verifies the packaged executable with an isolated shell and
controller replacement. The embedded bootstrap accepts an explicit daemon or runtime
component, independently selecting `bin/current` or `bin/runtime-current` through
the same immutable staging path. Both selectors can share a verified tree. Runtime
bootstrap is mandatory for a fresh daemon install or a legacy daemon-only upgrade:
when the archive includes runtime support and no runtime selector exists, the
installer validates and durably publishes its first runtime default before selecting
the daemon. Existing runtime pins remain independent, including during daemon
repair. Staging and exact activation never add an unreviewed component. An interrupted
bootstrap retains any generation already referenced by either selector.
Ordinary bootstrap also reuses the staging verifier to write a private immutable
receipt for each newly extracted generation with protocol metadata. Checksum
verification, extraction and hashing use one private snapshot of the archive.
Reused trees and their receipts remain unchanged; historical archives without
protocol metadata remain unverified, and unchecked local archives retain that
explicit status. A durable receipt survives a later publication failure for
diagnostics and reference-aware collection.
Runtime
installation validates its exact version/protocol report with bounded smoke output
and time, changes no supervisor registration and starts/restarts no service.
`puddle --version` includes the selected runtime build and its private protocol.
The same bootstrap supports `--stage-only` and exact `--activate-generation` with
an expected receipt digest. Staging copies its input before checksum verification,
checks exact version/protocol output, fingerprints the tree under fixed time/byte/file
limits and fsyncs a private receipt. It changes no selectors, wrappers or services.
Activation rechecks receipt identity, tree contents and smoke output, then selects
that generation without another release lookup or download. Failed activation keeps
the diagnostic stage and previous selection. This private local record is neither
an update approval nor another connection protocol. Runtime install/upgrade now uses
the durable coordinator and surviving updater. Daemon and combined updates share
transactional recovery. Runtime removal uses coordinated daemon removal with
reviewed retention/stop choices; reference-aware maintenance keeps live builds
pinned and collects only eligible unreferenced generations. There is no standalone
runtime-uninstall command or selectable backend to disable.

The update coordinator's private operation store lives under `updates/operations/`,
with a bounded `updates/operations.json` ledger in the host home. A current operation
and 32 historical terminal operations retain exact stage receipts and separate
preflight, approval, dispatch and verification identities. Revisions fence stale
writers; matching in-progress requests observe the same operation. A single-use
dispatch and OS-held worker claim prevent concurrent execution or replay after a
crash. Uncertain application/verification keeps the operation nonterminal until
explicit verified recovery, fencing delayed starts. The record is file-and-directory
synced through the existing private JSON writer; bounded reads fail closed. Runtime
and update claims share `security/claims.ts`, preserving the existing `runtime-claims`
inodes for owners launched by older builds. The host updater
connects that store to an independent one-shot systemd/launchd job. Its immutable
release supplies the exact Node binary, worker bundle and canonical `install.sh`;
the private job record is synced before supervisor dispatch and retained after an
uncertain reply. Workers claim the accepted dispatch once, activate its exact stage,
and verify the actual selected generation and executable metadata before completion.
Installer `--select-only` requires exact activation and preserves the recorded
supervisor, unit/plist files and running services. Selector publication is directory
synced. Worker children remain in the service process group, and worker lifetime is
bounded to three minutes. Runtime owners and workers share `host/services.ts` for
literal supervisor definitions and bounded dispatch commands. Systemd working
directories use literal, specifier-escaped paths rather than command-argument
quoting; native unit-parser checks cover runtime and updater definitions.

The private host-control dispatcher composes daemon and combined updates with
final quiescence and exact compatibility/impact approval. Unverified supervision or
compatibility remains blocked. Runtime and ordinary daemon CLI updates, launcher
handshake upgrades and frontend controls share the coordinator. Explicit recovery
uses retained execution evidence without replaying uncertain actions. Mandatory
bounded maintenance retires eligible completed jobs and collects only generations
proved unused; ambiguous references and rollback pins remain retained. Native
service-retirement, reboot and remaining recovery acceptance are still required.
