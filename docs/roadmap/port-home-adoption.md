# Adopting a home made by the earlier Windows port

Read again from 2027-01-02: since the fork protocol counter (`docs/roadmap/fork-protocol-counter.md`),
application 28.n for n from 47 to 120 reads as fork n. The text below keeps its numbers.

Status: design only. Nothing here is implemented. This document resolves open question 24 in
`windows-native.md` (decision D55: adopt in place instead of refusing). Two adversarial reviews
checked the first draft. Section 11 lists their findings and how this version resolves them.

The code was read at two commits. "Merged" means the integration branch at `dbf73f32b` (package
0.6.4, protocol 28.120, runtime 1.4, database official 56 plus fork track 16). "Port" means the
original Windows port at `838bb872` (268 commits on official v0.3.14, protocol 25.7). Paths that
begin `scripts/` or `docs/` are at the repository root, all others are under `packages/`. A claim
marked "inferred" was not read in code and must be checked when the commit that relies on it is
written.

## 1. The problem

A machine that ran the port has a Puddle home with the port's daemon, its logon task, its chats,
its account sign-ins and its worktrees. Today the merged build refuses that home at every entry:

- `refuseForkEra` throws when `bin\versions` holds any entry with a fixed-version name, when
  `bin\puddled.cmd` exists whatever its bytes, or when `bin\current` is a legacy junction (merged
  `cli/src/lib/installation/windows/install.ts:487-499`, names per
  `shared/src/node/installation/windows/layout.ts:64-75`). It runs before the install lock and
  again under it (`install.ts:204-208`, `install.ts:217-219`).
- `refuseForkEraTask` throws when the home's own task runs the port's supervisor or daemon
  (`install.ts:501-511`, matched by `isForkEraSupervisorAction` at merged
  `shared/src/node/windows-supervisor-task.ts:214-217`). It runs only when no test supervision
  mode is set (`install.ts:207-208`).
- The quiescent upgrade refuses the same signs (merged
  `cli/src/lib/installation/windows/upgrade-steps.ts:145-148`).
- Reading the installed version refuses a legacy selector (merged
  `cli/src/lib/host/windows/ops.ts:206-207`). `puddle launch` reaches this through
  `ensureDaemon` when the port is stopped (merged `cli/src/lib/connection/frontend.ts:73-175`).
- Task registration refuses a fork-era action (`windows-supervisor-task.ts:274-277`).

Every refusal prints `FORK_ERA_TASK_MESSAGE` (`windows-supervisor-task.ts:234-237`). It tells the
user to "move the home aside" without saying that this detaches every chat, account sign-in,
worktree record and setting. For the owner, whose priority is to continue chats exactly where they
left off, that instruction is the worst outcome on offer.

The port's data is close to the merged build's. Its database is official schema 28 with
`application_id` 0. All 28 port migration blobs are byte-identical to the merged ones (checked at
both commits, no difference). The merged daemon classifies such a file as `current (28,0)`, not
`legacy` (merged `daemon/src/db/fork/tracks.ts:78-119`), and migrates it forward through official
29 to 56 and fork 1 to 16 (merged `daemon/src/db/db.ts:57-82`). What stands in the way is the
installed software, the logon task, the live processes and any port client that can put them
back, not the data.

## 2. What the port leaves on a machine

From port code:

- `bin\versions\<X.Y.Z>\` release trees, fixed-version names with no generation suffix (port
  `cli/src/lib/installation/windows-install.ts:133-272`). Each holds `bin\node.exe`,
  `bin\puddle-hidden.exe`, `daemon\puddled.mjs` and `daemon\supervisor.mjs` (port
  `shared/src/node/windows-supervision.ts:143-150`, `358-363`).
- `bin\current`, a junction to one tree (port `windows-install.ts:659-669`).
- `bin\puddled.cmd`, whose exact content is written by `windowsLauncher` (port
  `windows-install.ts:129-131`), rewritten on every port install (`windows-install.ts:258`).
- `cache\` with downloaded zips (port `windows-install.ts:672-683`), `puddled.pid`,
  `runtime.json`, the marker `supervisor` (`task` or `detached`), `supervisor-elevated`, and
  `pty-roots.json` (port `daemon/src/pty/pty-roots.ts:42`), which the port clears on a graceful
  stop (port `daemon/src/daemon.ts:464`). `supervisor-elevated` records the pid of a supervisor
  that WMI started from an elevated SSH session (port `cli/src/lib/host/windows-host-ops.ts:363-382`).
- A logon task named `Puddle <16 hex>` (port `windows-supervision.ts:105-108`), the same name the
  merged build derives (merged `windows-supervisor-task.ts:46-49`).
- A supervisor process, a daemon process, and a connector when remote access is on. The port
  supervisor stops both children on its private `shutdown` request (port
  `daemon/src/supervision/windows-supervisor.ts:230-255`) and reaps leftover console programmes
  recorded in `pty-roots.json` (port `daemon/src/supervision/reap-daemon.ts:80-130`). The port
  daemon holds its control pipe until the database is closed, so "pipe gone" means "daemon gone"
  (port `daemon.ts:441-444`).
- Outside the home, possibly a port CLI installed by `scripts/install-cli.ps1` (default prefix
  `%LOCALAPPDATA%\puddle\cli`, launchers in `%LOCALAPPDATA%\puddle\bin`, a record
  `installation.json` of kind `puddle-cli`, port `scripts/install-cli.ps1:70-100`), and possibly a
  port desktop app installed per user by NSIS under the GUID derived from appId
  `code.puddle.desktop` (port `cli/src/lib/installation/desktop-update.ts:575-581`, read through
  HKCU at `581-622`). The port desktop never registers itself to open at login (no `openAtLogin`
  anywhere at the port).

What the two builds share, which makes adoption possible at all:

- IPC pipe names derive from the same HMAC of the canonical home (port
  `shared/src/node/security.ts:282-301`, merged `shared/src/node/security.ts:363-382`). The merged
  CLI reaches the port's pipes.
- The daemon host pipe's private `shutdown` request has the same shape at both (merged
  `shared/src/api/connection/connection-auth.ts:71`).
- The supervisor protocols do not match. The port sends `{t, challenge}` with no `v` (port
  `shared/src/node/windows-pipes.ts:113-153`), the merged envelope requires `v` (merged
  `shared/src/api/connection/supervisor-control.ts:46-50`). Each supervisor destroys the other's
  request without an answer (port `windows-supervisor.ts:230-255`, merged
  `daemon/src/supervision/windows/supervisor.ts:238-239`), and the port client reads that as
  `unavailable` (port `windows-pipes.ts:138`). So adoption needs a small port-protocol client.

What the two builds share that makes a port client dangerous after adoption:

- The merged desktop keeps appId `code.puddle.desktop` (merged `desktop/electron-builder.yml:21`).
  Once it has a Windows build it installs under the same NSIS GUID, registry keys and `Puddle.exe`
  as the port desktop (inferred from the appId, since the merged file has no `win` or `nsis`
  section yet).
- The merged standalone CLI installs to the port's prefix `%LOCALAPPDATA%\puddle\cli` with the
  same launcher directory (merged `docs/engineering/host/windows-native.md:381-383`).
- The port's daemon identity check matches the merged daemon too. It looks only for a `node`
  command line containing `<home>\bin\versions\` and `\daemon\puddled.mjs` (port
  `cli/src/lib/installation/windows-daemon.ts:143-148`), and the merged archive ships
  `daemon/puddled.mjs` (merged `scripts/lib/host-archive/layout.mjs:51`).

## 3. Resolved decisions

Each decision below is a real choice. The owner may overrule any of them.

- **D55.1 Adopt in place, never refuse without a way forward.** A port home is adopted where it
  is, after inspection and consent. The alternative of a fresh home beside the old one is in
  section 6.
- **D55.2 Local machine only.** Adoption runs only for the machine the CLI runs on. An SSH
  Windows host gets the refusal text of A2 with the command to run on that machine. Merged
  `ops.ts:106-110` already limits Windows host operations over SSH. Owner may overrule once the
  host helper grows an adoption mode.
- **D55.3 Two questions, each its own.** The first asks to inspect fully, which unpacks the new
  version into one new folder beside the port (A1, phase 2). The second, after the findings are
  shown, asks to adopt. The ordinary "update and connect?" answer never counts as either. A
  separate shell-owned callback asks, relayed to a detached frontend the same way as the daemon
  upgrade prompt (merged `cli/src/cli/daemon-upgrade-prompt.ts:1-60`). With no callback (a
  non-interactive run, or the desktop before stage 6) the A2 text applies.
- **D55.4 Disable remote access during adoption.** The port's remote protocol is 4 (port
  `shared/src/remote/protocol.ts:6`) and the merged one is 5 (merged
  `shared/src/remote/protocol.ts:7`). Adoption disables the port's registrations with the port's
  own connector, as the port's own removal does (port
  `cli/src/lib/installation/windows-remove.ts:128-147`). Phones are paired again afterwards.
  Owner may overrule to keep the files untouched and let the merged connector try them (whether
  it can read them is inferred, not checked).
- **D55.5 Keep a checked database copy before anything migrates.** Always, with no opt-out.
- **D55.6 Remove leftover port clients by default, first.** See A3. Removal, or a verified
  decline, is the first journalled step. Declining needs a second explicit confirmation or
  `--keep-port-clients`, and the owner is told what a kept port client can still do.
- **D55.7 Never rewrite stored paths.** See A4.
- **D55.8 First boot resumes only the chats that were live when the port stopped.** See A5. A
  "hold all" choice is offered at consent.
- **D55.9 Going back is a manual last resort.** See A6. No automatic rollback command. The
  port's task definition is kept in the journal to make the manual route possible.
- **D55.10 No wire protocol bump.** The journal, the first-boot record and the helper modes are
  private host records, not REST or WS shapes. `PROTOCOL_VERSION` stays as it is. The merged
  supervisor protocol is not changed either.

## 4. Mechanism for each requirement

### A1. Guided adoption at install, upgrade, launch and desktop bootstrap

**Entry seam.** A typed error `PortHomeFound`, a subclass of `CliError` with code `not_installed`
(merged `cli/src/lib/types.ts:23-52`, so no new code is added), carries the signs that were found.
It replaces the plain `CliError` at the four refusal sites: `install.ts:205` and `install.ts:218`
(the file signs), `install.ts:208` (the task), `upgrade-steps.ts:147`, and `ops.ts:206-207`.
`registerSupervisorTask` keeps its own refusal (`windows-supervisor-task.ts:274-277`). Adoption
reaches registration only after it has removed the task, and the register step checks again
immediately before registering (step 10).

The callers catch it and run adoption when a consent callback is present:

- `puddle install daemon`: `runWindowsInstall` (merged `cli/src/cli/manage.ts:141-200`) and the
  bootstrap branch (merged `cli/src/lib/installation/bootstrap.ts:88-104`).
- `puddle upgrade`: the Windows branch of merged `cli/src/lib/installation/upgrade.ts:33`.
- `puddle launch`: `ensureDaemon` (merged `frontend.ts:73-175`) in both places where a port home
  surfaces. When the port daemon runs, the handshake sees protocol 25 below 28 and takes the
  `upgradeDaemon` path, which calls the quiescent upgrade and meets `upgrade-steps.ts:147`. When
  the port is stopped, `installedVersion` meets `ops.ts:206-207`.
- The desktop: it calls the same `startLocal` and `ensureDaemon`. The merged desktop has no
  Windows build yet (merged `desktop/electron-builder.yml` has no `win` or `nsis` section). Stage 6
  supplies the callback as a dialogue. Until then the desktop shows the A2 text.

An existing journal changes what the callers offer: an unfinished one offers to resume, a finished
one whose signs have come back offers a fresh adoption that says so (see "A home adopted before").

**Inspection, phase 1: no persistent change.** Inspection runs before any question, from the CLI
alone. It changes no data file and adds no lasting file. What it may write, and the test in
commit 5 allows exactly this: the transient temporary files that `homeSecret` writes and removes
when a pipe name is derived, and the pipe secret files themselves if they are missing (merged
`shared/src/node/security.ts:670-690`, not expected on a port home, which derived the same names).
It reads:

1. Every `bin\versions` entry name, each tree's `VERSION`, and whether it is a verified port tree
   (its name is a legacy name per `isLegacyReleaseName`, its `VERSION` equals its name, it holds
   `daemon\puddled.mjs` and `bin\node.exe`, and it is not a reparse point). Other legacy-named
   entries are listed as unverified.
2. The pipes: the port supervisor through a new port-protocol client, `{t:'status', challenge}`
   with no `v`, expecting the port reply `{t:'supervisor', proof, pid, daemon, connector, stopping}`
   (port `windows-pipes.ts:113-153`), the host pipe through the shared shape, and the connector
   pipes. Each is `absent`, `answered`, `unavailable` or `unknown`.
3. Process identities from the shared process table (merged `shared/src/node/platform.ts`,
   `WindowsProcess` at merged `shared/src/node/windows-process-table.ts:32-49`): pid, creation
   time, command line and executable path. A port process is recognised by the port's own
   command-line patterns, in both their `bin\current` and `bin\versions` spellings: daemon (port
   `windows-daemon.ts:143-148`), supervisor (`windows-daemon.ts:163-168`), connector, and
   `puddle-hidden.exe`, which the task launches through the junction (port
   `windows-supervision.ts:143-150`). The executable path is compared as well where Windows
   reports it. Whether WMI reports a junction spelling or the resolved tree is not known
   (inferred), so both are matched. A node or `puddle-hidden.exe` process whose command line or
   executable is withheld (merged `windows-process-table.ts:39-48`) is listed as unverifiable.
4. The `supervisor-elevated` marker and whether its pid is alive. A live one means an elevated
   port supervisor, which a normal console cannot identify or stop, and the findings say so.
5. The task, through `inspectSupervisorTask` (merged `windows-supervisor-task.ts:170-206`), and
   its exported definition for the journal.
6. The `bin` entries, `pty-roots.json` roots and whether each root is still alive by pid and
   creation time, the home's ACL (merged `windowsHomeProblem`,
   `shared/src/node/windows-supervision.ts:191-197`), and `remote\supervised` (same file,
   `179-181`).
7. The database header through `readSqliteUserVersion` (merged
   `cli/src/lib/installation/windows/sqlite-schema.ts:1-58`, read without SQLite because the CLI
   ships no SQLite binding), and whether a WAL file is present.
8. Leftover clients and running frontends (A3).

Phase 1 findings are shown, with the first question: inspect fully, which unpacks the new version
into `bin\versions`.

**Inspection, phase 2: staging and row counts.** After the first yes, the CLI stages the candidate
generation into `bin\versions` under `bin\.install-lock` with the existing `stageGeneration`
(merged `install.ts:384-427`), which extracts inside the home because `extractWindowsArchive`
refuses anything outside it (merged `cli/src/lib/installation/windows/extract.ts:54-61`), and
writes its stage receipt (merged `shared/src/node/installation/windows/receipt.ts:172-221`). The
port never prunes `bin\versions` (port `windows-install.ts:259`, `672-683` prune only cache zips)
and resolves its own version through `bin\current` (port `cli/src/lib/installation/current-link.ts:20-30`),
so a new generation beside the port changes nothing the port uses. If the owner later declines,
or never adopts, the CLI removes that unselected generation under the same lock, as the installer
removes unselected generations after a failure (merged `install.ts:336`).

The staged helper then reads rows: `bin\node.exe daemon\host-update.mjs --inspect-port-home
--home <H>`. It opens the database read-only with the same open used by `inspectForkTrack`
(merged `daemon/src/db/fork/open.ts:41-100`). That open may create `-shm`, and `-wal` when none
exists, and cannot remove them (merged `open.ts:33-35`). They are listed as leftovers. It prints
bounded counts: chats by status, accounts by agent, and the path spelling findings of A4.

**The helper's executable boundary.** Today every helper mode on Windows must run from the
selected release: the guard requires `windowsHostExecutables` (a generation directly under
`bin\versions`, merged `shared/src/node/installation/workers.ts:37-66`) and that
`readSelector(home, 'current')` names it (merged `daemon/src/host/installation/entry.ts:85-96`).
On a port home `readSelector` throws `WindowsSelectorError('legacy')` (merged
`shared/src/node/installation/windows/selector.ts:178-182`), so no adoption mode could start. A new
guard, `windowsAdoptionExecutables` in `workers.ts`, applies to the adoption modes only:

- the same `windowsHostExecutables` checks, unchanged, so the helper still lies in a generation
  directly under `bin\versions`, with no reparse point on the way,
- `verifyStageReceipt` passes for that generation, so it is exactly the staged candidate,
- `bin\current` is a legacy selector, or absent, or names this same generation (after the select
  step),
- for `--adopt-port` and `--resume-port-adoption`, the journal names this generation and its
  receipt digest, so a resume can never switch to another candidate.

The trust argument is the same as for the selected release: the files are in the owner's private
home, pinned by a receipt the installer wrote from a verified archive. The catch at merged
`entry.ts:188-199` gains a third message, "The port home adoption could not be inspected or
continued". Tests for both guards are in commit 6.

**Consent.** The findings are shown in plain words: the daemon version, the schema, what will be
stopped, what will be removed, what is kept, what is quarantined, where the copy goes, the
estimated number of chats to resume and the remote access change. Consent binds a SHA-256
fingerprint of the stable findings only: tree names and receipts, the task definition, the
identities of the port's resident processes, clients, schema, path prefixes and remote
registrations. Chat statuses are not in it, because a running port changes them every turn (port
`daemon.ts:447-460`), and the resume count is shown as an estimate. If a fingerprinted finding
differs when acting begins, the adoption stops and asks again.

**Acting, after consent.** The helper runs `host-update.mjs --adopt-port --attempt <id>` (later
`--resume-port-adoption <id>`), new modes beside the existing ones (merged
`daemon/src/host/installation/entry.ts:42-61`, `112-195`). It writes a private journal
`<home>\installation\adoption\port.json` with the planned, started, finished and skipped states of
the shared action writer (merged `daemon/src/host/installation/action-writer.ts:1-60`). Throughout,
it holds the port's install pipe `ipcPath(home, 'install')`, on which a port installer polls every
500 ms for up to ten minutes (port `windows-install.ts:71`, `455-475`). The steps, in order:

1. **port-clients.** Removes the leftover clients the owner accepted for removal (A3), or records
   the exact list the owner declined with the second confirmation. Refuses while a port desktop
   window is open. Runs first, so that no port client can start the port again during adoption.
2. **disable-remote.** Only when the port connector has registrations. Runs the port's connector
   with `--disable-all`, as the port removal does (port `windows-remove.ts:128-147`).
3. **remove-task.** Reuses the removal's exact deletion, `unregisterRemovalTask` (merged
   `daemon/src/host/removal/windows/task.ts:58-83`, `195-210`): it deletes the task only while it is
   the user's own, runs exactly the inspected fork-era action and still exports the inspected
   definition. The exported definition is kept in the journal (bounded, private) for the manual
   route back.
4. **stop-port.** Sends the port supervisor `shutdown` with its proof, then the host pipe
   `shutdown` if the daemon still answers, then stops running port frontends (A3). A process is
   terminated only when its pid, creation time and port command-line pattern all match the
   inspected identity. The port itself matches the command line only and then terminates the
   listed pid with no creation time (port `windows-daemon.ts:204-230`, `251-289`), so the creation
   time check is new and must not be copied from port code. A port desktop window is never
   terminated. An uncertain outcome is observed, never resent.
5. **verify-stopped.** All of these must hold: the host, supervisor and connector pipes are
   `absent` (the port's own proof that its daemon has closed the database, port
   `daemon.ts:441-444`), no pipe reads `unknown`, no `pty-roots.json` root is alive by pid and
   creation time, no identified port process runs, no unverifiable process from phase 1 item 3
   still runs, and no live `supervisor-elevated` pid remains. If anything remains, the adoption
   pauses with a list and says how to close each one, including Task Manager's "Run as
   administrator" for an elevated supervisor. The pause never advises signing out (see
   "Resumable"). When verify-stopped passes, the helper records in the journal the exact ids of the
   chats that were `starting`, `running` or `waiting_input`, which is the set A5 resumes.
6. **keep-copy.** Writes the copy next to the database with the existing copy machinery:
   `VACUUM INTO` from a read-only connection, `quick_check`, row counts and digests, then rename
   (merged `daemon/src/db/fork/copy.ts:232-281`). The checker today requires the `legacy`
   classification (`copy.ts:185-212`) and `keptCopyPath` hard-codes `.before-fork-track-`
   (`copy.ts:38-41`). Both are generalised: the checker takes the expected classification and a
   reason, and the name takes a prefix, so this step writes
   `puddle.db.before-port-adoption-<user_version>` with the same numbered names and reuse of a
   matching copy. The journal records the copy's digest and the database's main-file and WAL
   fingerprint (size, modification time and both header counters) at copy time.
7. **remove-port-bin.** Each verified port tree is renamed into a private quarantine folder
   `cache\install\port-adoption-<attempt>\` and then deleted. Every other legacy-named entry in
   `bin\versions` (a partial tree left by a failed port reinstall, a tree with no `VERSION`) is
   renamed into the same quarantine and kept, not deleted, once no process runs from it.
   `bin\current` is unlinked only if it is a junction whose target is a port tree.
   `bin\puddled.cmd` is deleted if its bytes equal the port's `windowsLauncher` output, else moved
   into the quarantine and kept. The step finishes only when no `refuseForkEra` sign remains
   outside the quarantine, so an adopted home is never refused by a later install or upgrade.
8. **select.** Under the merged install lock `bin\.install-lock`, runs `repairSelectors` first
   (merged `selector.ts:296`), then selects the staged generation through `bin\current` and
   `bin\runtime-current` (merged `selector.ts:23-36`, a three-step change).
9. **first-boot.** Writes the first-boot record of A5, bound to the attempt id.
10. **register.** Inspects the task again, then registers the merged task with `start: false` and
    writes the installer marker, as the installer does (merged `install.ts:264-339`). It is the
    last act before the start, so a logon trigger has the smallest window, and the fence below
    still refuses a start until step 11 is recorded.
11. **start.** Records `started` durably, which lifts the fence, then starts once with the same
    start code that `--start-daemon` runs (merged `install.ts:855-865` runs it as a separate
    process), called in-process under the held exclusion. The helper keeps holding the port
    install pipe until the merged supervisor runs, then releases it. The merged supervisor takes
    the pipe with a fast retry (commit 9). No port client can be waiting at this moment unless the
    owner kept one, because step 1 removed them and step 4 stopped their processes. The helper
    checks again that no port client process runs immediately before release.
12. **verify-final.** Checks that the task is the merged one with the merged action, the marker
    says `task`, no `refuseForkEra` sign is back, no port process runs, and the port install pipe
    is held (the helper tries to listen on it and must be refused while no port process runs).
    Only then is the journal marked finished. A regression is reported as such, with what came
    back, and never declared a success.

The cache zips, `puddled.pid`, `runtime.json` and `pty-roots.json`, and any `-shm` or `-wal` left
by inspection, are harmless leftovers. They stay, and the final report lists them. The merged
build reads the marker `supervisor` as its own (merged `layout.ts:26`, `53`), and step 10 rewrites
it.

**Fences while a journal is unfinished.** Until step 11 is recorded `started`, the journal fences
every start and every installer:

- `requireNoPortAdoption(home)`, beside `requireNoHostRemoval`, is called by
  `selectedDaemonRelease` (merged `daemon/src/supervision/windows/daemon.ts:103-115`). A logon
  start of the merged supervisor between steps 10 and 11 is refused there the same way as under
  the removal fence, and the start step then observes that supervisor instead of starting a second
  one. How the merged supervisor behaves after a refusal is to be read when commit 7 is written
  (inferred: the same as under the removal fence).
- `refuseForkEra`'s callers, `--start-daemon` and `hasPersistentWindowsInstallation` (merged
  `ops.ts:233-253`) check for the journal, as the removal fence works (merged `layout.ts:37-60`).
  They raise `PortHomeFound` with the journal, and the callers offer to resume.

From step 11 on, the ordinary launch path works, so a crash after the start never leaves the owner
without a way to start Puddle. An entirely unattempted plan can be cancelled, which deletes the
journal and the unselected generation and leaves the port as it was.

**Resumable, never repeated blindly.** Every `--resume-port-adoption` first re-checks the
postcondition of every finished step, in order:

- port-clients: no removed client is back, and a declined list is unchanged,
- disable-remote: the registrations are still disabled,
- remove-task: the task is absent (or, after step 10, the merged one),
- stop-port and verify-stopped: the same conditions as step 5,
- keep-copy: the copy still passes its check, and the database fingerprint is unchanged since the
  copy (before the select step, so no merged daemon has opened it),
- remove-port-bin: no `refuseForkEra` sign is outside the quarantine,
- select: both selectors name the staged generation.

If any no longer holds, for example because the owner signed out and a kept port client
reinstalled the port, the helper stops, shows what came back and asks again. Reopened steps run
only under that new consent. A changed database fingerprint means the port ran again after the
copy, so keep-copy is reopened too. Then, for the step that is `started` but not `finished`, the
helper inspects again and either records `finished` because the desired state is observed, or acts
once more only when fresh evidence shows the exact inspected precondition still holds and the
effect is the same (deleting the same task definition, stopping the same identity). The one step
that is never repeated is `start`. After an uncertain start the helper only observes, runs
verify-final, and otherwise tells the owner to run `puddle launch`.

**A home adopted before.** If a finished journal exists and port signs have come back (a kept
port client reinstalled the port), inspection says so plainly: the database is already at the
merged schema and a port daemon may have written to it, which is unsupported. The adoption is
offered again with a new attempt id. keep-copy then uses the classification inspection recorded
(for example `current` at fork track 16), which the generalised checker accepts for this reason.

### A2. Refusal text

When adoption cannot run (no consent callback, an SSH host, a declined question), the new text
replaces `FORK_ERA_TASK_MESSAGE`:

> This Puddle home was made by the earlier Windows port (puddled X.Y.Z). This version can take it
> over in place and keep every chat, account sign-in, worktree and setting. Run
> `puddle install daemon` in a terminal on this machine to see what it would change and to
> confirm it.

If a declined or failed adoption needs a manual route, the text names the three port pieces (the
task, the supervisor, the `bin` entries) and never suggests moving the home aside. Where moving a
home aside is mentioned at all, in documentation for example, it must say that the new home starts
empty: every chat, account sign-in, worktree record, setting and remote pairing stays behind in
the moved folder.

### A3. A leftover port CLI or desktop app

**Why it matters.** A port client can undo adoption in three ways, read from port code:

- With no merged daemon answering (after Shut down, or during adoption before the start), a port
  launch or install stops any daemon its identity check matches, which includes the merged daemon
  (port `windows-daemon.ts:143-148`), and can point `bin\current` at 0.3.14 (port
  `windows-install.ts:257`, `659-669`). It then starts a daemon that never checks a schema ceiling
  (port `daemon/src/db/db.ts:8-40`) against a database at schema 56. Its behaviour against the
  newer tables is not known (inferred).
- A port installer that gets its lock while the merged build runs still writes `bin\puddled.cmd`
  (port `windows-install.ts:258`). Its `supervise` finds a `bin\current` that does not ship the
  port's `daemon\supervisor.mjs` (port `windows-supervision.ts:358-363`, the merged tree ships
  `daemon\windows-supervisor.mjs`, merged `windows-supervisor-task.ts:78`), and because the marker
  says `task` it unregisters the task of the same name, which is the merged task (port
  `windows-install.ts:309-316`). After that nothing starts Puddle at logon, and the merged
  installer refuses the home again.
- The port's `puddle remove daemon` takes no install lock at all. It unregisters the task by name,
  stops any daemon its identity check matches and removes `bin`, `cache`, `runtime.json` and the
  markers (port `windows-remove.ts:79-122`). With `--purge` it removes the whole home, database
  included. This works at any time, even while the merged supervisor runs.

When the merged daemon runs and answers, a port launch's handshake sees a newer major and refuses
with "puddle upgrade cli" (port `cli/src/lib/connection/handshake.ts:12-19`), which is safe. The
port CLI's launchers in `%LOCALAPPDATA%\puddle\bin` may also come first on PATH, so typing `puddle`
runs the port.

**Detection, by version, never by location alone.** The merged clients share the port's
locations (section 2), so a location or GUID alone proves nothing.

- A port CLI is a valid `installation.json` of kind `puddle-cli` under the port's default prefix,
  or under a prefix recorded there, whose installed trees carry a `VERSION` in the fixed set of
  port releases. Port CLI trees are named `<V>.<random>` (port `scripts/install-cli.ps1`,
  `stageName`), so the `VERSION` file decides, not the name. The fixed set is the port's published
  versions, pinned in code when commit 10 is written.
- A port desktop is the HKCU uninstall key for the shared GUID whose `DisplayVersion` is in the
  fixed set (port `desktop-update.ts:581-622`).
- The running adopter's own app and tree are never counted as leftovers, compared by
  `process.execPath` and the desktop's own install path.
- An npm global install of a port version found on PATH is reported only, because npm owns it.
- Running frontends are node processes running a port CLI tree, and `Puddle.exe` of a port
  desktop version.

**Decision (owner may overrule): offer removal by default, as the first step.**

- The port CLI is removed with the port's own rules (port
  `cli/src/lib/installation/standalone-cli.ts:248-283`) only when the record and the current
  junction belong to the port version. When the merged CLI has replaced a port CLI in the same
  prefix, only the old port version trees are removed, never the shared launcher, junction, PATH
  entry or record.
- The port desktop is removed through its registered uninstaller with `/S`, then the helper waits
  until the registration is gone, as the port itself does (port `desktop-update.ts:650-681`). Its
  app data under `%APPDATA%` stays (electron-builder keeps app data by default, inferred).
- Adoption refuses while a port desktop window is open, and asks the owner to close it. Its
  windows are not terminated, because the owner may be using them.
- Declining removal needs a second explicit confirmation, or `--keep-port-clients`. The warning
  says that a kept port client can reinstall the port whenever Puddle is shut down, and that its
  `puddle remove daemon` removes the new installation at any time, and with `--purge` the whole
  home with every chat.

### A4. Home path spelling against stored paths

The supervised merged daemon runs with the on-disk spelling of the home. The task passes
`--home canonicalWindowsHome(home)`, which is `realpathSync.native` (merged
`windows-supervisor-task.ts:26-36`, `90-94`), and the supervisor sets `PUDDLE_HOME` to that
(merged `daemon/src/supervision/windows/daemon.ts:168-170`, merged
`daemon/src/windows-supervisor.ts:32-39`). The port resolves the parent natively and keeps the last
segment as given (port `daemon/src/paths.ts:41-49`), and its supervisor also passed the canonical
home (port `windows-supervision.ts:87-94`). So port rows normally already carry the on-disk
spelling. Whether they do on the owner's machine is discovered at adoption time, never assumed.

**Decision (owner may overrule): report, never rewrite.** The helper compares
`H = realpathSync.native(home)` with the home prefix of stored paths under it:
`accounts.config_dir`, `sessions.worktree_path`, `sessions.canonical_worktree_path` and
`sessions.cwd`. A difference only in case is reported and adoption proceeds, because:

- resumes use the stored strings as they are (merged `daemon/src/sessions/service.ts:1485-1639`)
  and account directories are passed verbatim (merged `daemon/src/db/stores/accounts.ts:18-31`),
  and Windows resolves paths without regard to case,
- new placement keys come from Git's worktree metadata through `storedCanonicalPath` (merged
  `daemon/src/sessions/conversation-catalogue.ts:495-531`), so existing port worktrees map the same
  way they did,
- orphan worktree detection compares without case on Windows (merged
  `daemon/src/worktrees/manager.ts:487-499`),
- no migration from official 29 to 56 or fork 1 to 16 rewrites a path column (checked: only 029,
  043 and 047 mention these columns, in new tables, triggers and a guard for huddle rows, and fork
  F10 touches only `peer_access` at merged `daemon/src/db/fork/migrations/010-peer-settings.ts:20`).

Rows that point at a different folder altogether (a home that was moved earlier) are reported as
not resumable, which they already are for the port. Placement lookup is an exact string match
(merged `daemon/src/db/stores/conversations.ts:314-325`), so a case difference could create a
second placement for a worktree the catalogue finds again (inferred, low likelihood given the
above). The report names this.

### A5. First boot and interrupted chats

**What happens without any change.** A graceful port stop freezes live statuses, so rows stay
`running` or `waiting_input` (port `daemon.ts:447-460`). On first boot the merged reconcile marks
starting, running and waiting chats without a runtime binding as `interrupted` with reason
`daemon_restart` (merged `daemon/src/sessions/reconcile.ts:22-58`, called at merged
`daemon/src/daemon.ts:975`). The boot pass then resumes the newly marked ones one after another
when `autoResume` is on (merged `daemon/src/sessions/restart/boot-pass.ts:113-118`). Each resume
sends the restart note, one model turn ("continue working or waiting as appropriate", merged
`shared/src/api/profiles.ts:34`, built at `service.ts:1712-1728`). A terminal chat gets a fresh
shell (`service.ts:1539-1545`). The port did the same after its own restarts (port
`daemon.ts:396-405`). The setting carries over: both builds use config version 3 (port
`daemon/src/config.ts:22`, merged `daemon/src/config.ts:22`), so the version-3 migration that
turns auto-resume back on (merged `config.ts:57-59`) does not touch a port home.

**Decision (owner may overrule): resume only the chats that were live when the port stopped.**
This is what both builds already do after a restart with the default setting, so chats continue
exactly where they left off. Chats that were already interrupted or exited stay as they are. If
`autoResume` is off in the port's configuration, all chats are held. At consent the owner may
choose "hold all" instead.

**Mechanism.** Step 9 writes `<home>\installation\adoption\first-boot.json` with the chosen policy,
the attempt id and the chat ids recorded at verify-stopped. It is written before the task is
registered (step 10), so no logon start can boot without it, and the fence refuses any start
before step 11 anyway. The daemon reads it at boot and accepts it only when the journal's attempt
id matches and step 11 is recorded `started`. A record of another attempt, or with no journal, is
renamed to a discarded name and ignored, so a late record can never hold chats at an unrelated
restart. An accepted record is renamed to a consumed name durably before the first resume. The
boot pass's `held` predicate is already wired to pending second decisions (merged
`daemon.ts:1506`). The first-boot policy is combined with it: a chat is held when either holds it.
With "hold all" every id is held. If the daemon crashes part way, the chats not yet resumed stay
`interrupted` and can be resumed by hand. The consumed record is never read again.

**Hooks before resumes.** The chats resumed at once need working status hooks, and the port's
hooks name the port's `node.exe`, which step 7 deletes (A7). The startup account check that
repairs them runs in a background batch (merged `daemon.ts:966` calls `refresh`, which only starts
the batch at merged `daemon/src/agents/accounts/observations.ts:178-182`, and `reconcileConfigDir`
runs inside it at `294-296`), and `runBootPass` at merged `daemon.ts:1472` does not wait for it. So
on an accepted first-boot record the daemon calls the adapter's `reconcileConfigDir` directly, for
each account that owns a chat to be resumed, before `runBootPass`. It is a synchronous call at
`observations.ts:294-296`, so no wait bound is needed. A failed rewrite is reported on that chat
and the chat is held, not resumed with a broken hook.

### A6. Going back

**Fences.**

- The port's task is removed, so the port supervisor does not start at logon.
- The port trees, `bin\current` and `bin\puddled.cmd` are removed or quarantined, so nothing of
  the port can be started from the home.
- Leftover port clients are removed first by default (A3), and their running processes stopped,
  so no port installer is queued when the helper lets go of the install pipe.
- The merged supervisor holds the port's install pipe while it runs (commit 9). A port installer
  that starts while it is held polls and gives up after ten minutes (port
  `windows-install.ts:455-475`). One already waiting when the pipe is released would proceed,
  which is why clients are removed first and the helper checks for their processes immediately
  before release.
- A running merged daemon makes a port client's handshake refuse (port `handshake.ts:12-19`).
- The kept copy's name is never opened by any build.

**What cannot be fenced.**

- A kept port client. It can reinstall the port whenever the merged supervisor is stopped, for
  example after Shut down, which stops the supervisor and leaves the task (merged
  `docs/spec/host/shutdown.md:7-11`). Its `puddle remove daemon` takes no lock and works at any
  time (A3).
- A port daemon started by hand, or port trees restored from a backup or from the quarantine.
- Restoring the kept copy over the live database. The port never checks a schema ceiling, so a
  port daemon on a schema 56 database, or on the restored copy with newer runtime files beside it,
  is unsupported.

A later install or upgrade notices a port that has come back, through the same signs, and offers
adoption again (A1, "A home adopted before"). Going back is documented as a manual last resort:
Shut down, remove the merged task and trees, restore the copy, register the port task from the
definition kept in the journal, reinstall the port. Chats started after adoption are lost on that
route.

### A7. Sign-ins and accounts keep working

From code:

- Account rows map `config_dir` verbatim (merged `accounts.ts:18-31`). Puddle-managed account
  directories live under `<home>\profiles\<id>\` since migration 004, kept in line on disk by
  `reconcileProfileDirs` (merged `daemon/src/db/profile-dirs.ts:12-18`, called at merged
  `daemon.ts:520`).
- Claude Code launches with `CLAUDE_CONFIG_DIR` set to that directory (merged
  `daemon/src/agents/claude-code/index.ts:230`, merged `agent-view.ts:48`, port
  `claude-code/index.ts:134`). Codex uses `CODEX_HOME` set to the same column (merged
  `daemon/src/agents/codex/headless.ts:10`, the same at the port). The directories and their
  sign-ins are not touched by adoption.
- Sign-in state is read through `claude auth status` with that directory
  (`claude-code/index.ts:305-312`, `896-925`). No credential file is read by Puddle or by this
  design.
- The port's hooks run the port's `node.exe` (port
  `daemon/src/agents/claude-code/hook-command.ts:36-38`), which adoption deletes.
  `reconcileConfigDir` installs the status hooks (`claude-code/index.ts:457-467`) and replaces any
  hook group that runs the helper (merged `claude-code/hooks.ts:132-167`, replacement at
  `158-161`). It writes the account's settings file, not its credentials. Today it runs in a
  background batch that the boot pass does not wait for, so A5 calls it first for the accounts of
  the chats to be resumed.
- The migrations only add: official 053 adds command flags with a default, and fork F10 adds
  `peer_access` and switches it off for Gemini and Antigravity accounts (merged
  `010-peer-settings.ts:16-20`).

### A8. Tests

- **Windows twin of legacy-transition.** The existing test is POSIX only: a `/bin/sh` installer,
  a fake `systemctl` and fake daemon and owner entries (merged
  `daemon/test/updates/continuity/legacy-transition.test.ts:36-120`). The twin is
  `cli/e2e/windows-legacy-transition.test.ts`. It builds a Windows-shaped official-28 database
  with the existing `legacyDatabase` helper (merged `daemon/test/helpers/legacy-transition/database.ts:16-80`,
  which pins the digest of migrations 1 to 28). It reaches that helper by relative path, as
  `cli/e2e` already reaches daemon test helpers (merged `cli/e2e/windows-upgrade.test.ts:34`), and
  its SQLite binding through the `@puddle/daemon` workspace dependency (merged
  `cli/package.json:34`, resolution inferred). The helper also writes
  `test-default-runtime-launcher` (`database.ts:27`), which the twin deletes before running the
  installer. The twin lays out a fake port tree, pipes and frontends in a home inside `%TEMP%`, and
  runs the merged installer with `PUDDLE_TEST_WINDOWS_SUPERVISION=session` (merged
  `shared/src/node/windows-supervisor-start.ts:60-70`), so no real task is touched. In session
  mode the task refusal and task inspection are skipped (`install.ts:207-208`), so the twin covers
  the file signs, processes, journal and first boot, not the task. It joins
  `cli/e2e/windows-gate.txt`, checked by `scripts/check-windows-gates.mjs`. Build time: none beyond
  the existing built zip, as `windows-upgrade.test.ts` uses. Its neighbours take 42 to 73 seconds
  (merged `docs/acceptance/host/windows-native.md`).
- **Task step, at the seam.** Detection, export, exact deletion and the re-check before
  registration are tested with an injected PowerShell runner, as the removal task tests do for
  `daemon/src/host/removal/windows/task.ts`. These tests go under `daemon/test` and join its gate.
- **historical-first-upgrade cannot be adapted.** It rebuilds official v0.3.14, which never hosted
  Windows, under fake systemd (merged `daemon/test/helpers/legacy-transition/historical/README.md`).
  The port harness below is its Windows counterpart.
- **A real 838bb872 build.** `scripts/acceptance/port-home/build-port.mjs` exports the commit with
  `git archive` into a folder under `%TEMP%` (no worktree is registered), runs
  `pnpm install --frozen-lockfile` with the port's pinned pnpm 11.13.0, `pnpm build`, and the port's
  `scripts/build-tarball.mjs`, which makes win32 zips (port `scripts/build-tarball.mjs:25`, `93-96`,
  `462-477`). The zip is cached by commit. Build time is estimated at 10 to 20 minutes, not
  measured (inferred), and the first run records the real figure in the acceptance document.
  `cli/e2e/windows-port-adoption.test.ts` is opt-in through `PUDDLE_TEST_PORT_HOME=1`. It installs
  the port into a temporary home with the port's own session seam (port
  `cli/src/lib/host/windows-host-ops.ts:55-110`), creates chats with a fake agent, then adopts with
  the merged build, injects a crash at each step, resumes, and checks every row and path. It also
  runs a port install queued on the install pipe during adoption, and a port reinstall between a
  pause and a resume, and checks that resume notices both.
- **Official-28 database with Windows-shaped rows.** `daemon/test/db/port-home-rows.test.ts` opens
  such a database with the merged daemon and checks that no row is lost and every path column is
  byte-identical, including a case-differing home prefix. It joins `daemon/test/windows-gate.txt`.
- **Unit tests** for the signs, the port-protocol client, the fingerprint (chat statuses excluded),
  the adoption executable guard, each step's resume rule and postcondition re-check, the kept copy
  for `current (28,0)` and its new name, client detection with merged clients installed at the
  default locations, the first-boot record and its attempt binding, the journal fence in
  `selectedDaemonRelease`, and the install-pipe fence. The shared package has no Windows gate list
  (only `cli/e2e`, `cli/test`, `connector/test` and `daemon/test` have one), so tests that assert
  Windows behaviour go under `cli/test` or `daemon/test`.
- **Manual, by the owner.** Adoption of the real home, real agents continuing their chats, real
  task removal, the desktop uninstall, and pairing phones again. See section 9.

### A9. Files, commit order and documents

See sections 7 and 8.

## 5. Crash points

Each step records `started` before acting and `finished` after the effect is observed. Every resume
re-checks all finished steps first (A1, "Resumable").

| Point | What is left | What happens next |
| --- | --- | --- |
| During phase 1 | Nothing lasting | Inspection runs again |
| During phase 2 | A staging folder under `cache\install`, maybe an unselected generation, maybe `-shm` or `-wal` | The next run removes the staging folder and the unselected generation under `bin\.install-lock`, or reuses a generation whose receipt verifies |
| After phase 2, before the journal | An unselected generation in `bin\versions` | The port still runs. Refusals still apply. The generation is reused or removed by the next run |
| port-clients started | Some clients maybe removed | Detect again. Remove only what is still present and accepted. A desktop uninstall in progress is waited for, never started twice |
| disable-remote started | Registrations maybe disabled | Read the registrations again. If some are still enabled, ask before running the port connector again |
| remove-task started | Task maybe absent | Inspect the task. Absent means finished. The same definition means delete it once more |
| stop-port started | Port maybe partly stopped | Observe identities. Never resend to a process that changed. Terminate only exact matches |
| verify-stopped failed | Some port process alive | Pause with a list and how to close each. No advice to sign out |
| keep-copy started | A temporary copy file | The existing copy code removes an unchecked temporary file and writes again, or reuses a matching checked copy |
| remove-port-bin started | A quarantine folder under `cache\install` | Verified trees in it are deleted, kept entries stay. Each remaining entry is verified again before it moves |
| select started | Maybe no `bin\current`, if the crash fell between removing the old junction and renaming the new one | `repairSelectors` under `bin\.install-lock` completes or removes the change, then the selectors are read. The staged generation selected means finished |
| first-boot written | The record | Kept until the daemon accepts it for this attempt |
| register started | Task maybe registered | Inspect. The merged action present means finished. A logon start before step 11 is refused by the fence |
| start started | Daemon maybe running, fence lifted | Observe only. Never start again from the journal. `puddle launch` takes the ordinary path |
| verify-final failed | Something of the port came back | Reported as a regression with what came back. Resume re-checks and asks again |
| Migration interrupted | Database part way through numbered migrations | The merged daemon continues the migrations on its next start. The kept copy is intact |
| Resume pass interrupted | Some chats resumed, the record consumed | The rest stay `interrupted` and resume by hand |

A power loss while the journal is unfinished and step 11 is not started leaves the fences in
place: no installer, no start, and no task for the port. `puddle install daemon` finds the journal
and offers to resume.

## 6. Alternatives weighed

- **Keep refusing (the old default of Q24).** Safe for the code, fatal for the owner's priority.
  The only manual route loses every chat unless done perfectly. Rejected.
- **Fresh home beside the old one, then import.** Leaves the port home untouched, which makes
  going back trivial. But Puddle has no import of chats, accounts and worktree records, account
  directories live inside the home, and two homes with two tasks invite confusion. Rejected.
- **Let the port update itself.** The port has no path to the merged build, and its CLI would
  stop and reinstall 0.3.14 (A3). Rejected.
- **Do adoption in the CLI alone.** The CLI ships no SQLite binding
  (`sqlite-schema.ts:1-58`), so it cannot keep a checked copy or read rows. The staged helper
  already owns host actions. Rejected.
- **Extract the helper outside the home for inspection.** It would keep phase 2 from writing
  under the home, but both the extraction code and the helper guard refuse it (A1). New code
  outside those boundaries would need its own trust argument. Rejected in favour of staging a
  receipted generation and a narrow adoption guard.
- **Hand the install pipe from the helper to the supervisor.** A named pipe server cannot move to
  another process with the primitives Puddle uses. Rejected in favour of removing clients first
  and a fast takeover.
- **Rewrite stored paths to one spelling.** Touches every path column and gains nothing Windows
  does not already give. Rejected (D55.7).
- **Resume every chat, or none.** Every chat would wake chats the owner had deliberately left.
  None would contradict the restart behaviour both builds share. Both kept as choices only ("hold
  all" at consent).
- **Terminate the port by image name.** Too broad. Rejected in favour of exact identity.

## 7. Commit plan

Tests come first in each commit and fail before the change. Documents change in the same commit
as the behaviour.

1. **docs: this design.** This file and Q24.
2. **test: port-home rows.** `daemon/test/db/port-home-rows.test.ts`, added to
   `daemon/test/windows-gate.txt`. It passes already if the claims in A4 hold, which is the point:
   it pins them before any code moves.
3. **test: Windows legacy-transition twin.** `cli/e2e/windows-legacy-transition.test.ts` and its
   fixture helpers, added to `cli/e2e/windows-gate.txt`. It first asserts today's refusal, then the
   adoption once commit 10 lands (the assertion is flipped in commit 10).
4. **shared: signs and refusal text.** New `shared/src/node/installation/windows/port-home/signs.ts`
   (the file and task signs, read only) and the new A2 text replacing `FORK_ERA_TASK_MESSAGE`.
   `PortHomeFound` in new `cli/src/lib/installation/windows/port-home/found.ts`, thrown at the four
   sites. Failing first: tests under `cli/test` that expect the typed error and the new text.
5. **cli: phase 1 inspection.** New `shared/src/node/installation/windows/port-home/protocol.ts`
   (port supervisor status and shutdown without `v`), `shared/src/node/installation/windows/port-home/clients.ts`
   (leftover clients by version, frontends, used by the CLI and the helper),
   `cli/src/lib/installation/windows/port-home/inspect.ts` and `fingerprint.ts`. Failing first: a
   test that phase 1 leaves no persistent change under a temporary home, allowing only the
   transient secret temporary files, and client detection tests with merged clients at the default
   locations.
6. **daemon: phase 2, the guard and the kept copy.** Staging for adoption in
   `cli/src/lib/installation/windows/port-home/stage.ts` (reusing `stageGeneration`), the
   `windowsAdoptionExecutables` guard in `shared/src/node/installation/workers.ts`,
   `--inspect-port-home` and the third failure message in `daemon/src/host/installation/entry.ts`,
   new `daemon/src/host/installation/port-adoption/inspect.ts`, and the generalised checker and
   `keptCopyPath` prefix in `daemon/src/db/fork/copy.ts`. Failing first: guard tests (outside
   `bin\versions`, receipt mismatch, another selected generation), a copy test for `current (28,0)`
   with the new name, and a spelling report test.
7. **daemon: journal and steps.** New `port-adoption/journal.ts`, `steps.ts` and `verify.ts`,
   `--adopt-port` and `--resume-port-adoption`, the task step reusing
   `daemon/src/host/removal/windows/task.ts`, `requireNoPortAdoption` in
   `shared/src/node/installation/windows/layout.ts` called from
   `daemon/src/supervision/windows/daemon.ts`, and the fences in `ops.ts` and the installer.
   Failing first: one test per crash point in section 5, the postcondition re-checks, the seam
   task tests, and a logon start refused between register and start.
8. **daemon: first-boot policy.** New `daemon/src/sessions/restart/first-boot.ts`, wiring in
   `daemon.ts` before the boot pass, combined with the existing `held` predicate. Failing first:
   tests that only live chats resume, "hold all" holds every one, a record of another attempt is
   discarded, a crash leaves the rest interrupted, and hooks are reconciled before resumes.
9. **daemon: install-pipe fence.** The merged supervisor (`daemon/src/windows-supervisor.ts`)
   holds `ipcPath(home, 'install')` while it runs. For its first minute it retries every 100 ms,
   faster than the port's 500 ms poll, then every 30 seconds until held, with no timer once held.
   Failing first: a test that a second listener on that pipe is refused, and that the supervisor
   takes the pipe within 100 ms of its release.
10. **cli: wiring, consent and client removal.** Callers in `manage.ts`, `bootstrap.ts`,
    `upgrade.ts` and `frontend.ts`, the `confirmPortInspection` and `confirmPortAdoption`
    callbacks and their relay in `daemon-upgrade-prompt.ts`, the fixed set of port releases, and
    `--keep-port-clients`. Failing first: the commit 3 twin flipped to expect adoption, and tests
    that the first upgrade answer never counts as consent.
11. **acceptance: the 838bb872 harness.** `scripts/acceptance/port-home/build-port.mjs` and
    `cli/e2e/windows-port-adoption.test.ts` (opt-in, not in the gate).

## 8. Documents each commit changes

- Commit 1: this file, `docs/roadmap/windows-native.md` Q24.
- Commit 2: `docs/acceptance/host/windows-native.md` (the new gated test).
- Commit 3: the same acceptance file.
- Commit 4: `docs/spec/clients/bootstrap.md` (the refusal text at lines 9 and 11),
  `docs/engineering/host/windows-native.md` (decision 5 at line 93 mentions the fork-era refusal),
  `CHANGELOG.md` under `### Frontend`, `#### Changed`.
- Commit 5: `docs/engineering/host/windows-native.md`.
- Commit 6: `docs/spec/host/fork-data.md` (the kept copy, beside "Two migration tracks"),
  `docs/engineering/host/windows-native.md` (the adoption guard), `CHANGELOG.md` under
  `### Daemon`, `#### Added`.
- Commit 7: `docs/spec/host/windows-native.md` ("Distribution and bootstrap"),
  `docs/engineering/host/windows-native.md`, `CHANGELOG.md` under `### Daemon`, `#### Added`.
- Commit 8: `docs/spec/host/windows-native.md`, `CHANGELOG.md` under `### Daemon`, `#### Added`.
- Commit 9: `docs/engineering/host/windows-native.md`, `CHANGELOG.md` under `### Daemon`,
  `#### Changed`.
- Commit 10: `docs/spec/clients/bootstrap.md`, `CHANGELOG.md` under `### Frontend`, `#### Added`,
  and one `CLAUDE.md` line: port-home adoption lives in
  `cli/src/lib/installation/windows/port-home/`, `shared/src/node/installation/windows/port-home/`
  and `daemon/src/host/installation/port-adoption/`, consent is its own question, port clients are
  identified by version, and stored paths are never rewritten.
- Commit 11: `docs/acceptance/host/windows-native.md` (the harness, the measured build time, the
  manual steps).

## 9. What stays manual

- Adopting the owner's real home, after the owner has read the findings. Nothing installs over
  the everyday Puddle without the owner's yes.
- Checking that real agents continue their chats with their history.
- Real removal of the port's logon task. Tests use the session seam and a PowerShell stand-in.
- Uninstalling the port desktop app, and checking its app data afterwards.
- Pairing phones again after remote access was disabled.
- Measuring the port build time on the first harness run.
- Checking whether WMI reports a junction spelling or the resolved tree for a process started
  through `bin\current`.

## 10. Discovered at adoption time, never assumed now

- The real home's schema version and WAL state.
- The real home's path spelling against its stored rows.
- Whether a port CLI, a port desktop app or a port npm install exists, and which versions.
- Whether the logon task exists, and its exact action and definition.
- Which port processes run, whether any is elevated, and whether remote access is registered.

## 11. Review findings and how they were resolved

Two reviewers checked the first draft against merged `dbf73f32b` and port `838bb872`. Every
finding was checked again against the code. All of them hold, and each changed the design.

- **Signing out during a pause reopens the port, and resume trusted finished steps.** Holds:
  client removal was not journalled, and a port launch after sign-out finds the lock free and
  reinstalls (port `cli/src/lib/connection/cockpit.ts:194-200`, `windows-install.ts:159`, `257-258`,
  `311-342`). Resolved: client removal is step 1, the pause never advises signing out, and every
  resume re-checks the postcondition of every finished step and asks again when one fails.
- **Step 10 handed the install pipe to nobody, and a queued port launch removes the merged
  task.** Holds: a queued port installer proceeds on release, writes `puddled.cmd` and, finding no
  port supervisor in `bin\current` with marker `task`, unregisters the task of the same name (port
  `windows-install.ts:244-258`, `309-316`, `windows-supervision.ts:358-363`). Resolved: clients are
  removed and their processes stopped before release, the helper keeps the pipe until the merged
  supervisor runs, the supervisor retries every 100 ms at first, verify-final checks the result,
  and the A6 claim is corrected.
- **Task registration came before the first-boot record, and the supervisor ignored the
  journal.** Holds: `selectedDaemonRelease` honours only the removal fence (merged
  `daemon/src/supervision/windows/daemon.ts:109-115`). Resolved: the record is written before
  registration, registration is the last act before the start, `requireNoPortAdoption` fences
  every start until step 11, and the record is bound to the attempt id.
- **Unverified port entries left an adopted home that every later install refuses.** Holds:
  `refuseForkEra` refuses any legacy-named entry and any `puddled.cmd` (merged `install.ts:487-499`).
  Resolved: unverified entries move into the quarantine and are kept, the step finishes only with
  no sign left, and a home adopted before has its own path.
- **The crash table treated the selector swap as atomic.** Holds (merged `selector.ts:23-36`).
  Resolved: the select step runs `repairSelectors` first, and the table covers a missing selector.
- **Some precedent claims were inaccurate.** Holds: the read-only open may create `-wal` (merged
  `open.ts:33-35`), and the port never checks creation time (port `windows-daemon.ts:204-230`).
  Resolved: both statements are corrected, and creation time is stated as a new requirement.
- **The helper could not run its new modes.** Holds: the Windows guard requires the selected
  release under `bin\versions` (merged `entry.ts:85-96`, `workers.ts:37-66`), a legacy selector
  throws (merged `selector.ts:178-182`), and extraction refuses paths outside the home (merged
  `extract.ts:54-61`). Resolved: phase 2 stages a receipted generation inside the home after the
  first question, and a narrow adoption guard replaces the selected-release check for the
  adoption modes only.
- **The merged clients share the port's identities.** Holds: the merged desktop keeps appId
  `code.puddle.desktop` (merged `desktop/electron-builder.yml:21`), and the merged CLI uses the
  port's prefix (merged `docs/engineering/host/windows-native.md:381-383`). Resolved: detection is
  by version against a fixed set of port releases, the adopter's own app and tree are excluded, and
  shared launcher, junction, PATH entry and record are never removed from a merged CLI.
- **The journal fence blocked adoption's own start.** Holds: the start step ran while the journal
  was unfinished. Resolved: recording step 11 `started` lifts the fence, the start runs in-process
  under the held exclusion, and the ordinary launch path works from then on.
- **verify-stopped could pass beside a live or elevated port daemon.** Holds: it did not require
  absent pipes, and Windows withholds an elevated process's command line (merged
  `windows-process-table.ts:39-48`, port `windows-host-ops.ts:363-382`). Resolved: absent host,
  supervisor and connector pipes are required, `unknown` pipes and unverifiable processes pause
  the adoption, and a live elevated marker is shown at consent.
- **The hook repair ran in a background batch.** Holds (merged `daemon.ts:966`,
  `observations.ts:178-182`). Resolved: on an accepted first-boot record the daemon calls
  `reconcileConfigDir` for the affected accounts before `runBootPass`, and holds a chat whose
  rewrite failed.
- **A port `puddle remove daemon` is not fenced by the install pipe.** Holds (port
  `windows-remove.ts:79-122`). Resolved: A3 and A6 name it, and declining client removal warns
  about it.
- **The consent fingerprint included live chat statuses.** Holds (port `daemon.ts:447-460`).
  Resolved: only stable findings are fingerprinted, the count is an estimate, and the real set is
  recorded at verify-stopped.
- **Process identification did not match the port.** Holds: the port recognises its processes
  by command line, including the junction spelling (port `windows-daemon.ts:163-168`). Resolved:
  both command-line spellings and the executable path are matched, and the WMI spelling is a
  manual check.
- **The session-mode twin never reaches the task refusal.** Holds (merged `install.ts:207-208`).
  Resolved: A8 says so, and seam tests with an injected PowerShell runner cover the task step.
- **Test helper paths were wrong, and the copy name needed a code change.** Holds: the helper and
  README live under `daemon/test/helpers/legacy-transition/`, and `keptCopyPath` hard-codes its
  prefix (merged `copy.ts:38-41`). Resolved: paths corrected, the cross-package reach and the test
  marker are addressed, and commit 6 lists the prefix change.
- **Inspection did write under the home.** Holds (merged `security.ts:670-690`, staging under
  `cache\install`). Resolved: phase 1 states its transient writes, phase 2 staging is asked for and
  stated, and the test asserts no persistent change rather than no write.

Reviewer notes also adopted: the `held` predicate is combined with the existing pending-decision
check (merged `daemon.ts:1506`), the task step reuses the removal's exact deletion and keeps the
definition, and the desktop uninstall cites the port's own silent uninstall and wait (port
`desktop-update.ts:650-681`) instead of marking it inferred.
