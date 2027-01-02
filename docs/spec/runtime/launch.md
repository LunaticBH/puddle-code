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
boot before consuming intent. The native Windows port (in development, outside the
v1 host platforms) derives that UUID from the installation's `MachineGuid` and the
memory manager's `BootId`, replaces the process-group check of a host-session owner
with a refusal of any job that kills on close or that the ConPTY helper cannot read,
and, before retiring a dead Windows owner, ends what is still attached to the
consoles in its private `pty-roots.json` (never a GUI programme, a `Start-Process`
child or a detached process), only once its recorded pid and creation time no longer
run and only for an owner of this boot; a record the reap must keep (the helper
unavailable or silent) holds that retirement for at most ten minutes. Runtime storage records the supervision kind `windows` for owners the Windows
supervisor will parent. That supervisor (`windows-supervisor.js --home <home>`, on its proof-checked private pipe, `packages/shared/protocol/fork.md`) starts each dispatched `windows` owner once as a detached hidden child, never restarts one, relays the runtime `shutdown` request, ends what an exited owner left on its consoles and re-adopts live owners after its own restart; nothing starts it yet. A Windows daemon chooses an owner's lifetime by asking that supervisor's pipe before any service manager: a proven supervisor that is neither contained nor stopping gives `windows` (the record is written `dispatching`, one `start-runtime` follows, then `dispatched`; removal of an inactive owner sends `stop-runtime` and is confirmed when `runtimes` lists no live owner, an absent supervisor counting as removed), no pipe gives `detached` with `host_session` lifetime, created through WMI `Win32_Process.Create` outside the daemon's jobs (a WMI refusal refuses the launch), and a foreign, silent or contained supervisor makes the lifetime unavailable. The supervisor (for `contained`) and a `host_session` owner (for its lifetime check) read the job they were started in once, at their entry, before they start any ordinary child, and later checks use that reading, since a process can read as in a job after its own first ordinary child (docs/engineering/host/windows-native.md, decision 8). That reading gives the helper 30 s to start and then 5 s to answer, a helper that does not start, does not answer or cannot show the job counts as contained, and the reading is not taken again. Because a programme's start there was seen to stall for up to 16 s, the waits on these processes allow for it: the CLI waits 95 s for a supervisor to answer, a daemon 80 s for an owner it started to come up (15 s off Windows), a daemon waits 90 s for the supervisor's answer to `start-runtime` (below the supervisor's own 120 s bound for answering a request) and the CLI waits 150 s for a Windows daemon it started or installed (docs/engineering/host/windows-native.md, decision 8). Runtime protocol compatibility covers both live IPC
and retained state, with supported majors advertised by each candidate daemon.
Host archives carry `HOST_CAPABILITIES.json`, generated through the built daemon's
passive `--host-capabilities` command. Update preflight reads bounded metadata from
the exact staged generation rather than invoking unknown candidate executables.
That metadata also records `database_schema_version`, the build's highest existing
SQLite migration number. It is application storage evidence, not another protocol
or permission to roll back. The file is parsed strictly by older readers, so the
fork's two counters (§3, "Two migration tracks") travel in `FORK_CAPABILITIES.json`
beside it, `{ format: 1, version, database: { upstream, fork } }`, generated through
the built daemon's passive `--fork-capabilities` command. From fork 121 it also carries
`protocol: { fork }`, the release's fork protocol counter (docs/spec/connections/fork-api.md,
"Fork protocol counter"), so an offline gate reads the release as two counters. A release
without it is read by the legacy rule from its version. Readers drop unknown
keys of the outer object and of `protocol`, so a later field is additive and never blocks
an update, and a breaking change needs `format: 2`. `database` stays strict, since an
unknown field there would mean a third migration track, and `version` must still equal
`HOST_CAPABILITIES.json`'s. While upstream's ceiling is
below 67, `database_schema_version` states 67, so a pre-merge fork daemon or CLI,
which compares that one number with its own single counter, can still move forward.
Merged readers use the pair whenever `FORK_CAPABILITIES.json` is present, and treat
a candidate without it as a pre-merge or official build, which can take only a
database it reads by one number. Daemon update preflight rejects missing or insufficient
candidate support, binds both observed counters into approval, and rechecks them
after asynchronous probes. The worker requires the candidate's fork metadata and
checks the shutdown checkpoint's pair again before selector changes. Runtime-default
updates do not inspect daemon storage. On startup, the daemon refuses a newer or
invalid counter on either track before changing journal mode or running
application/migration writes, closing the handle on failure. Compatible older databases still migrate forwards normally;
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
