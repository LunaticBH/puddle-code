# Persistent-runtime acceptance

See [runtime ownership](../../spec/runtime/ownership.md) for the design. Persistent ownership is standard behaviour, without an enable/disable option. Implementation remains in progress:
daemon composition now defaults to installed independent runtimes. Explicitly
unsupervised hosts can use a labelled host-session owner; daemon updates refuse
limited or unknown lifetimes. Native SSH/logout/reaper acceptance remains required;
the limited fallback does not promise permanent detached persistence or managed
updates without a service manager.
Passing these foundation checks does not establish seamless production upgrades.

On 4 November 2026 the user deferred the remaining real-provider/CLI-database,
interactive desktop/native installed-service, SSH logout/lifetime and actual
reboot/purge checks as manual release acceptance. Native Linux verification was
already deferred. These manual checks no longer block implementation completion;
they are not recorded as passed. Native-provider workload evidence remains part
of that manual follow-up. The available automated checks below still apply.

## Evidence by topic

- [Release notes, archives and ownership fixtures](foundation.md)
- [Removal, restoration and service startup](removal.md)
- [Host updates, catalogue and frontend authority](updates.md)
- [Activation, checkpoint and adoption checks](adoption.md)
- [Native supervision and terminal continuity](native.md)
- [Code, programmes and owner resources](execution.md)
- [Operation store and recovery evidence](operations.md)

## Remaining release gates

The resource baseline report (2026-11-04)
records explicitly invoked 1/10/50-owner plain-shell measurements and fixture regression
ceilings. It covers production controller re-adoption, not complete daemon startup.
Production limits now cover aggregate runtime IPC frames and daemon terminal-view
snapshots/output/input; the resource report records their ceilings and failure
behaviour. The macOS plain-shell fixture now also enforces calibrated owner self
CPU/reaped-child CPU/interrupt-wakeup ceilings at 1, 10 and 50 owners: respectively
1%/1%/6 per second, 3%/3%/60 per second and 15%/15%/350 per second. CPU is a
percentage of one core. Independent upper-bracket comparisons require valid
calibrated native data; missing macOS evidence fails rather than falling back to
coarse `ps` CPU or zero. These are fixture investigation thresholds, with explicit
twofold/threefold margins in the report, not provider performance guarantees.
Provider, active-output and slow-consumer workload measurements remain open.
Native Linux execution is deferred by user instruction for 0.4.0 rather than a
release blocker; retain automated Linux-path coverage and label native behaviour
untested. These fixture limits do not close every resource gate below.

The completed process-baseline run measured the 1-, 10- and 50-owner samples with
the unchanged memory guard. At 50, summed owner RSS was 2,669 MiB and median
re-adoption was 416 ms; all existing fixture ceilings passed and all sampled
processes were confirmed absent after cleanup. Earlier guard/contention refusals
remain in the report. Those runs established process-level idle baselines without
explicit canonical-screen health checks. The updated harness seeds one shell
marker per owner once, verifies canonical marker/persistence/history health
before warmup and after each adoption outside its timer, and never replays the
seeded input. The final run from clean `85c66bd` passed all three scales after
initial screen admission and restoration moved before native PTY creation. At
fifty, summed owner RSS was 3,607.73 MiB, self CPU 2.8121% of one core,
reaped-child CPU 5.8599%, interrupt wakeups 103.35/s and median re-adoption
425.26 ms. All unchanged health assertions and fixture ceilings passed in
154.77 seconds; all 101 sampled processes were independently confirmed absent.

Earlier failures remain preserved separately. The first health-checked run passed
its one- and ten-owner samples
and active CPU/wakeup ceilings, then stopped on a rollback-journal safety refusal
while scaling towards fifty. A subsequent resample after the journal-race fix
passed one owner, then failed the initial ten-owner health check: a snapshot
request returned a generic correlated failure throughout the read-only deadline.
An explicit ten-owner startup diagnosis reproduced initial host geometry admission
refusal, which led to the bounded preparation fix above. No ten/fifty-owner
resource result is inferred from those failed runs. Both runs
and the diagnostic confirmed tracked process cleanup and preserve their raw
evidence separately. The final healthy run closes this automated gate; the old
process-only artifacts alone are not evidence of healthy canonical screens.
Owner screens/raw history and host-wide
programme-result charges now have explicit bounds, and verified retired raw logs
use bounded compaction. Runtime owners now share a sealed host memory ledger,
with pre-dispatch admission, process-lifetime claims and bounded idle returns.
Logs, checkpoints and IPC decoding retain their charges across asynchronous work.
The updated launchd controller-replacement check passed with this composition.
Fake-Codex pressure/retention checks also passed; native-provider and active-output
workload verification remain open. Incremental
filesystem inventory and fixed temporary persistence slots are implemented, but
a physical host filesystem quota is outside this design. The managed memory
limits do not include arbitrary native-agent stores or total process RSS.

Record platform, Node, release and provider versions with results. Run native
provider checks from a plain shell; never launch the production daemon from an
agent session. Retain logs and before/after identities for each result.

- Deferred, non-blocking native Linux acceptance: exercise actual systemd user
  services and an installed daemon upgrade on Linux;
  generated-unit tests alone are insufficient. Verify process/cgroup separation
  and clean removal of completed owner registrations.
- Exercise the real daemon's launchd restart and installed upgrade on macOS.
  Record main PTY, shell-job and provider-sidecar PIDs, a shell variable and cwd,
  then demonstrate continued work while the daemon is absent.
- Cover all supported providers in interactive and headless modes, including
  exact lifecycle changes and conversation collisions during controller outages.
- Exercise native hooks/plugins from pinned release trees, Codex's proxy and
  app-server, shell environment, mouse modes, snapshots and port ownership.
- Verify SSH persistent and attached-lifetime hosts, truthful capability reporting,
  lost replies, incompatible runtime versions and two competing controllers.
- Repeat the calibrated 1/10/50-owner fixture on controlled runners, retaining
  its enforced memory/CPU/wakeup/descriptor/adoption ceilings. Establish matching
  native-provider workload evidence. Linux native runs remain deferred;
  macOS plain-shell ceilings do not establish their behaviour.
- Run real packaging/update failure, frontend notification, relay authority,
  retention/removal and adjacent-execution cases from the roadmap's full matrix.

These deferred manual release checks remain unverified until matching evidence
has been collected. They no longer block this implementation goal under the
user's decision above. A skipped native test, fake provider or generated supervisor
definition cannot be reported as a passed native/platform check.
