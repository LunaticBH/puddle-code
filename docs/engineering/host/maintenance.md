# Host updates, participation and recovery

[Back to CLAUDE](../../../CLAUDE.md)

Host-update operation state lives under daemon `updates/operations/`; do not equate
its private ledger with host authority, preflight or completed adoption. Keep unknown
execution nonterminal until positively verified recovery. Claim release after a crash
never resets dispatch consumption. Shared host claims live in `security/claims.ts`;
retain the historical `runtime-claims` directory and hashed lock filenames so older
live owners keep excluding newer controllers.
The coordinator uses the existing private host-control channel (application 25.7),
with bounded correlated calls and participating authority. Local/SSH leases are
host-wide; ordinary profile-scoped connector leases and HTTP tokens cannot enter
maintenance. Application 26.0 adds the separately granted exact-device private
maintenance bridge described below, without widening ordinary profile access.
Maintenance traffic never renews a lease. Recheck authority after async work and before durable dispatch;
after consumption, lost replies are observation-only. CLI preparation reuses the
existing transport and installer, and only the caller that created the operation
stages its files. Runtime-default apply reinspects exact approval evidence. Application
25.10 adds separate interruption consent bound to the exact release/impact fingerprint;
missing consent never permits daemon-owned work to be stopped. Older clients retain
the blocked review shape. Production daemon activation uses
`updates/maintenance/daemon.ts` to drain writers before pausing discovery/reconciliation.
Retain the hold after accepted or uncertain
dispatch; release only after an unaccepted attempt or positively fenced recovery.
Application 25.11 adds explicit completion recovery through `puddle updates --operation <id> --recover`.
Hold dispatch/execution claims, fence the old worker and verify its recorded process
group has ended before completing from fresh adoption/selection evidence. Record the
worker's own group durably before any activation; its commands must not detach.
Maintenance release after worker execution requires ended-group evidence too. Missing
records, permission errors or reused groups retain the hold; never signal a stored
group to recover it. Completion verification never continues an incomplete installation.
Ordinary daemon upgrades share runtime updates' `cli/src/lib/installation/host/upgrade.ts`
and `apply.ts`, including exact interruption approval through a shell-owned callback.
Recheck participating authority after prompts; missing consent leaves staged work intact.
Observe lost activation replies without retry, and never fall back to bootstrap after
a coordinator/inspection failure. Passive modern metadata also blocks blind installation
when the daemon cannot connect. `installation/host/start.ts` and `auth/readiness.ts`
share selected-service startup and authenticated observation between launch and explicit
stopped-host upgrades. The selected pinned updater's `--start-daemon` mode uses
`daemon/src/host/startup/` with existing claims and installer exclusion, requiring
unchanged supervision and the selected executable. Release only the controller before
one start; never rewrite configuration, selectors or controller records. A dispatched
unfinished update requires recovery, while undispatched preparation may survive startup.
Retain ended-worker checks for completed operations. Lost startup replies never cause
another start, legacy installation or attached fallback. Share supervisor marker and
definition readers under `host/supervision/`. Explicit startup/recovery may reset only
the exact positively stopped systemd unit's `start-limit-hit` result. Keep controller
exclusion through reset and repeat current configuration/database/runtime checks before
start; lost reset replies must not dispatch a start. Share stopped-service parsing in
`host/supervision/stopped.ts`. Loaded-idle launchd recovery shares
`host/supervision/launchd.ts` with running inspection: verify GUI context and exact list
columns, retain controller/update exclusion,
recheck the idle job, unload it once and prove removal before bootstrapping the validated
plist. Never trust the previously loaded definition or treat idle as shutdown proof;
lost unload replies stop the attempt. Database/runtime checks still precede controller
release. `host/installation/lock.ts` and `scripts/install.sh` share a permanent private
regular `bin/.install-lock` inode and non-blocking flock (Linux's flock command/macOS's
system Perl). Never unlink it during operation. Pass its descriptor to bounded commands
so surviving children retain exclusion after parent SIGKILL; close it for long-lived
nohup daemon launches. Stage scratch files under `cache/install/`. Legacy directory
locks have no owner proof and must not be automatically removed. Coordinated
removal/purge is implemented; native removal and reboot acceptance remain required.

Application 25.13 exposes local/SSH `GET/POST /frontend/updates` through the existing
gateway, including Vite. Keep browser schemas in `shared/api/connection/frontend-updates.ts`
and control/projection beside the existing `cli/lib/host/updates/` helpers. Preparation
reuses `installation/host/updates.ts`; activation remains a separate exact approved
request. Never accept browser-selected transports, receipts, paths, tarballs or commands.
Require exact Origin/browser authority. Give each mutation a cancellable existing
host-control channel tied to the parent frontend lease and browser request lifetime,
so pre-dispatch revocation reaches the coordinator without revoking other windows.
Do not retry an uncertain mutation or fall back to offline dispatch. Public replies
omit private stage/worker evidence and blocker paths. Supporting local/SSH frontends
now expose recorded status and explicit offline continuation. Remote maintenance
uses the separate application 26.0 grant; offline continuation stays local/SSH.
Application 25.14 adds optional host-update catalogue reads. `daemon/updates/catalogue/`
owns bounded runtime-build presentation and one lazy 30-minute release poller, retaining
timestamped last-known results and cadence across daemon replacements. Share latest-stable
lookup/source parsing in `shared/node/releases/` with CLI/desktop; do not add per-window
GitHub polling or native-store scans. Publish the repository in host archive builds too.
Frontend staging takes its source from private host catalogue metadata, never browser data
or an unrelated client override. Availability is not checksum verification or admission;
discovery must never activate, restart or silently advance a pinned version. Keep
`host-updates-changed` host-wide and excluded from profile leases, and send catalogue
fields only to callers requesting them. Browser controls and window offers live together
in `web/features/host-updates/`. Share one status query between Settings and shell offers;
refresh on host invalidations/reconnect, never retry or queue a mutation for reconnect.
Keep preparation, impact review and apply separate; match the current operation revision
and exact interruption fingerprint before exposing approval. Preserve dismissal across
React remounts in the same window. Compatible release skew must not become an update
condition. Keep recorded/offline recovery distinct from fresh service proof;
native desktop-dialog and remaining platform recovery acceptance remain open.
Live recovery diagnostics reuse the existing blocked review in requested status replies.
Share adoption checks with proof creation; diagnostic reads never write proof or complete
operations. Keep private runtime targets in CLI output only, redact browser targets,
and block daemon preflight on pending runtime persistence. Recovery never implicitly
stops or resumes a degraded session.
Application 25.15 adds local/SSH session runtime inspection/restart. Keep orchestration
in `sessions/runtime/`, reusing RuntimeControls' queue/clean-exit observation and normal
SessionService resume. Fingerprints bind the exact owner, placement, native ref, shell
generations and selected release. Recheck authority and selection before replacement
intent; stale/lost replies never authorise another restart. The inspector lives beside
workspace session actions under `sessions/runtime/`; it lists affected terminals and
lost process state. Remote profile leases/connector operations remain excluded pending
their explicit integration. Never restart existing runtimes as part of installation.
Application 25.16 adds optional live/recorded observation provenance to frontend update
status. Disconnected reads reuse the trusted local/SSH helper, retain browser authority
checks and discard replies after cancellation or connection changes. Never present a
recorded operation as fresh service/adoption proof.
Application 25.17 adds explicit `continue-offline` through the selected OS/SSH helper
under the existing frontend browser authority/Origin boundary. Keep it separate from
live recovery; never fall back after a lost mutation. Require supporting staged metadata
and the pinned participating dispatcher. Input/channel closure and signals revoke pending
acceptance, while accepted independent jobs continue. Reuse the existing private envelope
and correlated requests; do not issue or renew a daemon lease or expose this to the relay.
Read-only `puddle updates` falls back to the existing local/SSH bootstrap helper
when authority cannot connect. Share bounded ledger validation through
`shared/src/node/installation/updates.ts`; label recorded evidence and never use
it for fresh adoption, cancellation or dispatch. Inspection must not open SQLite
or start a service.

Application 25.12 adds explicit `--continue`, using private authority online and the
separate `--continue-update` OS/SSH helper offline. `cli/src/lib/host/updates/continuation.ts`
validates the staged daemon's capabilities and pinned worker before invoking its
exact revision once. Share passive metadata, executable and attempt readers under
`shared/src/node/installation/`; never copy daemon mutation logic into the CLI.
Inspect recorded acceptance after a lost reply without redispatch. Status includes
public recovery ids/revisions/consumption only when `include_recovery` is requested;
consumption is not proof of liveness or completion. Never fall back to offline
dispatch after an uncertain live mutation. This offline helper remains local/SSH;
granted remote maintenance uses online private control only.
Worker step intent lives in `updates/worker/actions.ts` with private shared schemas
under `installation/actions.ts`. Persist intent before any stop/select/start step;
never overwrite an existing journal or infer replay permission from started steps. Finished entries do
not substitute for fresh service/adoption checks, and missing old journals cannot
prove a command was never attempted. Use the existing installer and supervisor
helpers inside these boundaries.
Shutdown observation is shared through `updates/verification/shutdown.ts`; normal
updates and internal recovery must verify the exact service definition, checkpoint
and released original controller before retaining its claim. Recovery's common
dispatch/execution exclusion lives in `updates/recovery/claim.ts`. Recheck authority
and ended-worker evidence after asynchronous probes; never mint a new controller
epoch or issue another stop to recover a lost reply. Candidate compatibility uses
the same checkpoint gate as ordinary execution. Public continuation reuses this gate.
Recovery worker dispatch/execution lives under `updates/recovery/worker/`, sharing
the original updater's pinned executable checks, service definitions, journal writer
and completion verifier. Persist each accepted attempt before dispatch and its process
group before component commands. Fence pending attempts and check every consumed
group before completion recovery or maintenance release. `recovery/actions.ts`
merges every consumed journal and validates historical acceptance fingerprints;
never let a later early failure reset earlier attempted work. `recovery/continuation.ts`
retains either the original stopped hand-off or fresh replacement adoption, sharing
`verification/daemon.ts` with completion. Running continuation never stops/restarts
the replacement or changes its controller. Recheck current adoption before commands;
connector startup needs an unattempted stopped service or separately accepted restart evidence.
`recovery/restart/` handles a fresh explicit daemon start after confirmed service
loss. Hold the existing controller claim, read current SQLite/WAL data without
migrations, and bind current schema, runtime inventory/default and selectors into
the accepted attempt. Reinspect before releasing the controller for startup; never
infer absence from an active flag, failed HTTP probe or stale PID. Share bounded
inventory inspection with preflight. `checkpoints/requirements.ts` retains original
and restart-observed owners for fresh adoption, including later launches. Packaged
crash/start-limit acceptance remains unfinished. A fresh explicit recovery can accept
`connector_restart` evidence for an attempted connector start only after unchanged
service, ended outgoing PID and absent manager checks. Bind the approved service and
selected generation, recheck before startup/after any rate-limit reset, and never turn
an observation-only attempt into permission to start. Healthy replacements need no
restart. Native connector recovery acceptance remains open. These private records add
no network protocol.

- The internal removal runtime phase under `host/removal/` acquires update/controller/installer exclusion before opening SQLite, requires an existing current schema without migration, and reuses runtime reconciliation and serial controls. Review binds exact owners, placements, native refs, terminal generations and pinned releases; output cursors and sizes do not change interruption impact. Keep retention distinct from stopping, refuse pending stop replay, and drain admitted work before releasing claims. Retain the outer removal guard across service shutdown and offline runtime handling; child commands inherit installation exclusion and the controller must drain before guard release. Internal service teardown reuses exact definition/process/shutdown checks, preserves definitions until confirmed shutdown, and requires controller ownership plus fresh supervisor absence before completing unregistration. The bounded private `installation/removal/services.json` record pins exact service reviews, original definition bytes and selected release; definitions may contain environment values and never leave host storage. Updates and removal share `host/installation/action-writer.ts` for durable serial intent. Reopening cannot repeat a consumed action; explicit inspection needs fresh process/service/source evidence. An active record fences daemon/selected-service startup, update ledger mutations and the embedded installer; status reads remain available, and missing selectors never authorise legacy bootstrap. Cancel only an entirely unattempted service plan under exclusion, atomically retaining one private cancelled review. Attempted removals require recovery. Internal `host/removal/restoration/` publishes and syncs original service definitions without replacement, records reload/enable intent and verifies consumed commands without replay. Retain controller/update/installer exclusion and the removal fence until fresh source/shutdown/enablement checks permit ordinary startup. Bound historical restoration records; never restore application data or change runtime selectors. Application 25.18 gates trusted local/SSH removal inspection and explicit restoration before `puddle install daemon` takes its already-installed shortcut. Export only bounded state/id; never private service sources. Pin the selected helper and exact removal id, require an existing journal for continuation, and observe an exact hand-off before ordinary authenticated startup. Application 25.19 connects public removal to durable remote disablement, service stops and a fresh offline runtime review. Retain by default; interactive approval or `--stop-runtimes` stops exactly reviewed owners. Record completion after controller drainage and bind it to a fresh attempt id so older receipts cannot complete failed attempts. Fence connector startup/re-enablement during removal. Keep persistent hosts out of legacy deletion. Application 25.20 adds coordinated `--purge` with separate runtime-stop consent, verified retirement and a kernel reboot barrier before fresh worktree review/deletion. Retain permanent locks/claims, pinned binaries and private recovery records; active purge fences installation/restoration even after data detachment. Continue bounded deletion only after positively acknowledged calls; lost replies are observation-only. Ordinary removal and upgrades need no reboot. Release collection runs through mandatory bounded maintenance outside the upkeep it pauses, retaining the current controller and update/installer claims. Reuse fresh reference review and exact inode quarantine. Runtime executable retirement requires an unchanged fence across verified kernel boots; update retirement requires ended groups and exact service removal. Preserve binding/native/replay data and archived terminal operations. Protect successful rollback history per component using ledger chronology; ambiguous archived ordering remains pinned. Full native platform/provider/reboot acceptance remains required. Runtime persistence health callbacks receive successful saves too; only actual degraded reports latch a failure, and one writer's success cannot clear another's failure.
