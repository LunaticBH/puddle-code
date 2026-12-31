# Native Windows hosts (fork)

Fork additions to the [specification](../../../SPEC.md). Each part names the SPEC section it extends. Upstream's topic files hold the base contract.

## Persistent runtimes (0.4.0)

Extends SPEC §2.

Native Windows hosts (in development, stage 4) keep these rules with Windows primitives
that only the pinned helper's `--start-daemon` calls so far (§10): the selectors are directory junctions changed in two
steps under the lock and repaired on every acquisition, the lock is the same permanent
`bin\.install-lock` held with an exclusive share mode (children do not inherit it, so
staging uses private random directories), the supervision marker holds `task` or
`detached`, and the stage receipt's Windows tree digest omits mode bits and flags reparse
points (PROTOCOL.md, "Private Windows installation records").

On a Windows home (stage 4, local only) the same coordinator removes one service: the
resident supervisor and its supervision. The review records the marker (`task` or
`detached`), for `task` the logon task's exported XML after checking that it is this
user's and has exactly the home's one action, and the supervisor's pid and creation
time. Stopping sends the supervisor `stop-connector` then `stop-daemon` and waits until
it reports both stopped and nothing serves the home's host pipe; the supervisor stays
resident so that `--stop-runtimes` stops reviewed owners through its `stop-runtime`.
Unregistration sends its `shutdown` once (retained owners keep running), then deletes
the task through `Unregister-ScheduledTask` only while its owner, action and exported
XML are unchanged, and requires Task Scheduler to report it absent; an unreadable Task
Scheduler is never absence, and a `detached` home's step is a verified no-op that keeps
its marker. The record directory must be owned by the user (or SYSTEM or
Administrators) with no other principal granted access; before a first removal creates
it, the home's own owner and DACL, which it will inherit, are checked instead, so a home
whose protection failed refuses before anything is recorded or stopped. An exported task
definition above 16 KiB is refused at review, so its base64 form always fits the one
environment variable that carries it to the later steps. Restoration re-registers the
recorded XML without `-Force`, so an existing task of the name refuses it, and
`puddle install daemon` then starts the selected daemon once through `--start-daemon`;
a later `puddle install daemon` on a home whose restoration already handed off asks the
helper again, so a lost start is made once after the authority probe, as on POSIX.
The supervisor refuses to start a daemon while a removal fence exists. `--purge` is
refused on Windows before anything is asked or run, the legacy deletion script is
never reached there (a Windows home without persistent markers is refused before any
probe, question, worktree sweep or frontend stop), and release collection is not
scheduled on Windows hosts: the daemon logs how many release trees it keeps instead.

On Windows the owner never journals the console's own title: a backslashed
absolute `.exe` path, or (K25) a title equal to the path of the main PTY's
launched program (the file its ConPTY lifecycle resolved and started), compared
without case, slash direction, surrounding quotes or a `\\?\` prefix. Both
checks read the whole title, before the 80-character cut. Every other title is
kept, and other platforms keep every title.

## Distribution and bootstrap

Extends SPEC §10.

- **Windows development host archive** (stage 4, not yet published): `scripts/build-tarball.mjs` on a Windows machine writes `puddled-v<X.Y.Z>-win32-<arch>.zip` with System32's `tar.exe` and a `<zip>.sha256`. The tree is the POSIX one without sh launchers and without `daemon/install.sh`, with `bin\node.exe`, `bin\puddle-conpty.exe` (the ConPTY helper), `bin\puddle-hidden.exe` (a GUI-subsystem launcher that starts its programme with a console that has no window, passes its command line on verbatim and relays its status, so the logon task and WMI can start the supervisor without a window) and `daemon\windows-supervisor.mjs`, plus node-pty's win32 prebuilds without debug symbols. `scripts/lib/host-archive/layout.mjs` plans each platform's layout and the build checks its stage against it, every PE file's machine against the architecture, the zip's listing against the stage and the checksum. Its runtime is the pinned Node from the build cache, the build machine's own `node.exe` when that is the pinned version, or the pinned download; `--development-node <node.exe>` instead ships a named runtime of the native modules' ABI, and a `--development-node` without a path is refused rather than read as absent. Only a checksum-verified pinned download (fresh or cached) is release grade: for a named runtime or the build machine's own `node.exe`, whose bytes are not checked against `SHASUMS256.txt`, the build output names the source and marks the archive as never to be published. Signing, arm64 and the release matrix are not built yet.
