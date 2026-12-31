# Purge, retention and release collection

[Back to SPEC](../../../SPEC.md)

Application 25.19 wires `puddle remove daemon` to this coordinator for local and SSH
targets. It asks before disabling remote access and stopping daemon-owned work, then
reviews independent runtimes under exclusive offline ownership. The default retains
runtimes; an interactive choice or `--stop-runtimes` explicitly stops the exact reviewed
owners and shell generations. The CLI also names independent huddles in this review:
retention leaves their triggers/scripts running, and live terminal counts do not
represent that work. Stop consent covers huddle work alongside agent/shell jobs.
`--yes` alone retains them. Finish rechecks the review,
uses existing durable runtime stop intent, verifies unregistration and drains the
controller before recording an exact attempt receipt. A lost reply is inspected,
never resent; a later explicit removal continues the recorded service id. Changed or
unavailable evidence remains unresolved. Remote disablement precedes either service
stop and is verified again before completion; profile enablement and new connector
startup are fenced meanwhile. Registration credentials and grants are retained but
disabled, including after deliberate reinstallation.
If disablement stops partway through the profiles, a later explicit removal continues
through the selected connector helper with the exact removal id. It requires the same
selected release and started disable action, and rechecks that record across async
boundaries. Existing profile writer locks serialise inspection and disablement. Already
disabled registrations are observed and synced without rewriting or sending another
request; still-enabled registrations follow ordinary disablement. A lost live reply
also observes an already-persisted disabled result. This is reconciliation of a durable
disabled state while re-enablement is fenced, not replay of a session command. Finished
disable steps remain observation-only; renewed enablement then blocks removal.
The CLI preserves data and selected/pinned release files and directs users to
`puddle install daemon` for restoration. Persistent installations cannot reach the
legacy recursive deletion script. Application 25.20 enables coordinated `--purge`
with separate runtime stop consent (`--yes` also requires `--stop-runtimes`). It
retires every retained runtime under its launch/dispatch/owner claims and records
the kernel boot UUID after verified service removal. Because service absence and
exited rows do not prove escaped provider descendants ended, data deletion requires
a different kernel boot and explicit fresh dirty/unpushed worktree review. Exact
reviewed roots are quarantined and deleted without following links, at most 512
objects per helper call. The CLI continues only positively acknowledged batches,
bounded by 64 calls and 60 seconds; unknown/nonzero replies stop continuation.
The permanent installation/claim namespace, `bin` generations, controller record and
installation/update recovery records (including saved service definitions) remain.
Active `purge.json` fences startup,
installation and restoration after data detachment; final archival as `purged.json`
permits fresh installation. Unknown ownership, runtime records, Git state or kernel
boot evidence keep deletion blocked. Ordinary removal and updates need no reboot.
After completed purge, passive removal inspection identifies the retained service
installation as removed until explicit restoration. `puddle install daemon` reuses
the existing restoration journal and startup readiness path: prior-boot purge proof
permits ignoring obsolete process observations, the original service journal stays
unchanged, and a durable action recreates the supervisor marker. Configuration
restoration never restores deleted user data. Repeated install observes an existing
hand-off/readiness without starting the daemon again; historical purge evidence does
not override a later removal or completed restoration.
Complete platform/provider/reboot acceptance remains required. Successful runtime disposition or service unregistration
alone never authorises deleting a release, runtime record or home.
The internal collection review under `host/installation/collection/` reads bounded
release/reference inventories while retaining installer/update/controller exclusion
and the update-writer claim. It pins selectors, retained runtime bindings and helper/
supervisor executables, update receipts/checkpoints and worker/recovery jobs even
outside bounded operation history, plus retained removal records. Ended bindings
still pin their build until descendant/asset retirement is proven. Unknown or unsafe
evidence prevents a review. The release inventory tolerates an owned regular `.DS_Store`
file in `bin/versions` that is not writable by other users, leaving it untouched; reference
directories and all other unexpected entries retain their strict validation.
Verified unreferenced generations become candidates after
seven days; the fingerprint binds their receipt, inode, reference list and candidate
set. The separate executor accepts at most 32 generations into a private serial
journal, rechecks references under the same exclusion, atomically quarantines each
exact inode and deletes at most 512 filesystem objects per invocation without
following links. Lost intent/rename/completion writes reconcile source/quarantine
evidence; unknown or replaced trees remain untouched. The collecting helper pins its
own build. Only the current and previous completed collection journals are retained.
Tests include killing the helper after quarantine and continuing under fresh process
claims. Mandatory daemon maintenance now invokes this executor outside the upkeep
it pauses, borrowing the current controller and retaining update/installer exclusion.
Terminal attach, input, resize and theme messages remain available during collection.
Daemon updates and shutdown fence this terminal traffic alongside other client requests.
It starts after 30 seconds, coalesces terminal-update observations with a five-minute
minimum between attempts and runs every 30 minutes when idle. Successful deletion
passes schedule another bounded pass after five minutes until a fresh review finds
no candidates, so partial quarantines and releases beyond the journal limit continue
without another startup or update. Each pass has a
five-second deadline and an aggregate reference-inventory budget of 16 MiB,
16,384 entries and 8,192 references; separate control/journal/proof reads retain
their existing per-record/action limits. Shutdown fences scheduling and drains the
pass before releasing runtime control or SQLite.

Reference retirement remains separate from deletion. A runtime's unchanged durable
launch fence must span different verified kernel boots before its executable
references retire; bindings, native conversations and replay history stay intact.
Completed updater/recovery jobs require ended-group and exact service-removal proof.
Terminal operation evidence is retained before bounded ledger eviction. Rollback
pins protect at least two successful operations per component; ambiguous archived
ordering retains all unretired candidates, rather than guessing from wall-clock
timestamps. Unknown evidence stays pinned. Isolated tests verify these paths and
live runtime/shell continuity; native service/reboot/provider acceptance remains
outstanding. Coordinated purge shares the bounded no-follow tree deletion helper.
