# Supervision, runtime selection and update preparation

[Back to SPEC](../../../SPEC.md)

Persistent runtimes and frontend-managed host updates are required standard behaviour
from 0.4.0, without an enable/disable setting or selectable legacy backend. The
production paths described below are implemented; native provider, platform,
reboot and remaining acceptance evidence is tracked in the
[persistent-runtime acceptance script](../../acceptance/persistent-runtimes/README.md).
Native Linux execution and the remaining real-provider, interactive desktop,
native installed-service, SSH/logout and actual reboot/purge checks are deferred
as manual release acceptance by the user's explicit verification decisions.
Available automated checks still apply; no native pass is inferred. Daemon composition uses
the installed independent runtime for terminals and interactive/headless agents.
Only internal fixtures can select the legacy in-process backend. Each launch probes
the host user service manager through the same inspection used by update preflight,
then pins the runtime selector before recording intent. An invalid installation
never falls back to daemon-owned PTYs. When the manager is unavailable, an owned
`nohup`/`none` installation marker permits one detached owner with an explicitly
limited host-session lifetime. Its private intent precedes dispatch, its own process
group is checked before any provider/PTY starts, and authenticated adoption proves
readiness. During launch, only an attached owner's explicit `prepared` state may
be rechecked ahead of ordinary reconciliation backoff. Storage, transport and
adoption failures retain recovery backoff; maintenance admission and the committed
binding, terminal and journal checks still gate readiness. A failed supervised
dispatch never tries another lifetime. Runtime
inspection shows the limitation; daemon-update preflight blocks limited or unknown
lifetimes while runtime-default updates leave those owners alone. Separation from
the daemon and ignoring SIGHUP do not prove logout/cgroup survival. Permanent
detached persistence is not claimed. Managerless hosts retain this labelled fallback,
and managed updates remain unsupported without a usable service manager. Native
SSH/logout/reaper acceptance remains required; a separate runtime-holding SSH
channel is an investigation, not shipped functionality or a required continuity
promise for the limited fallback. New launch records retain the kernel boot UUID
when available; detached launches require it, and an owner refuses a recorded UUID from another/unverified
boot before consuming intent. Runtime protocol compatibility covers both live IPC
and retained state, with supported majors advertised by each candidate daemon.
Host archives carry `HOST_CAPABILITIES.json`, generated through the built daemon's
passive `--host-capabilities` command. Update preflight reads bounded metadata from
the exact staged generation rather than invoking unknown candidate executables.
That metadata also records `database_schema_version`, the build's highest existing
SQLite migration number. It is application storage evidence, not another protocol
or permission to roll back. Daemon update preflight rejects missing or insufficient
candidate support, binds the observed host schema into approval, and rechecks it
after asynchronous probes. The worker checks the shutdown checkpoint's schema
again before selector changes. Runtime-default updates do not inspect daemon
storage. On startup, the daemon refuses a newer/invalid SQLite `user_version`
before changing journal mode or running application/migration writes, closing the
handle on failure. Compatible older databases still migrate forwards normally;
restoring old application data over continued runtime events is never a recovery step.
The compatibility inspector reuses the daemon's runtime bindings and authenticated
connections, checks supported majors and exact owner identity, and refuses unknown
records or an inventory changed during inspection. Runtime-only default selection
checks the current daemon's support without requiring adoption of existing owners.
This inspection does not authorise dispatch or replace impact, capacity and
quiescence checks; the coordinator composes those checks before dispatch.
The daemon also composes an interruption inventory from its existing PTY, notebook,
compilation and puddlang managers, including idle kernels and watchers. Runtime-only
default selection has no interruption impact. Controller-scoped fingerprints and
execution identities detect replacement work; they do not freeze new admissions
or authorise interruption. Final quiescence and explicit approval are separate coordinator steps.
The combined inspection uses fresh bounded storage probes and reports unsaved state,
binding its fingerprint to the exact operation/stages and runtime/impact identities.
Blocked or changing observations yield no fingerprint. Available-space measurements
remain advisory headroom, without a reservation or migration-size guarantee.
Supervision inspection corroborates the installer marker with the current daemon
PID and service identity, and includes that evidence in the fingerprint. It probes
the user manager without starting services, rejects stale/unknown supervision and
leaves manual daemons untouched during runtime-default changes.
Before read-only preflight, authorised daemon-update staging may repair a legacy
group/other-writable supervisor marker. Require an owned regular single-link file
in an owned non-shared-writable home, corroborate its kind with the exact live daemon
and service definition, then recheck the pinned inode, contents and authority before
removing only shared write bits. Failed repair leaves normal preflight blocked;
status and inspection never mutate permissions or start services. The worker
executable verifies its own PID under the recorded independent service;
systemd scopes must not contain one another. Before daemon activation, preflight
also fingerprints the existing unit and drop-ins or bounded launchd plist. The
worker rechecks configuration and outgoing service identity, issues one supervisor
stop (not a signal subject to automatic restart), then awaits its exact shutdown
checkpoint and released controller. It holds the controller claim across selector
changes, releases it before starting the unchanged service, and requires fresh
adoption proof. Daemon and combined transactions share runtime-default selection's
canonical installer. Partial changes or lost replies remain recoverable without
automatic rollback or replay. Production composition now supplies final maintenance
to private host-control daemon dispatch. Supported incomplete installations use
explicit continuation; complete installed upgrade and native failure-recovery
acceptance remain outstanding.
