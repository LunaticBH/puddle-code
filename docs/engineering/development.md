# Development commands and native test boundaries

[Back to CLAUDE](../../CLAUDE.md)

```
pnpm install            # workspace install
pnpm dev                # daemon TypeScript watch + web (Vite); start daemon separately
pnpm --filter @puddle/web dev:preview # UI with sample data, no daemon; localhost:5174
pnpm --filter @puddle/web test:preview # browser checks against the running preview
pnpm --filter @puddle/web test:windows:headless # window flows in headless Chromium; requires UI preview
pnpm build              # all packages; web assets land inside the CLI (packages/cli/dist/public)
pnpm test               # vitest across workspaces
pnpm lint               # eslint + prettier check
pnpm test:e2e           # after build: isolated daemon/frontend process tests, no browser download
pnpm test:remote        # transport, host authority and live relay authentication tests
pnpm test:mobile        # after build: isolated HTTPS browser/connector/daemon flow (Playwright Chromium)
pnpm test:ssh           # after build: loopback OpenSSH integration (sshd + ssh-keygen required)
pnpm build:tarball      # self-contained puddled tarball for this platform (dist-release/)
                        # on Windows: an unsigned development .zip (SPEC §10); `--development-node
                        # <node.exe>` ships a non-pinned runtime of the native modules' ABI
pnpm build:cli-tarball  # standalone CLI archive (after build; same output directory)
pnpm --filter @puddle-code/desktop start   # run the Electron shell (after pnpm build; NOT from
                                      # inside an agent session — see the puddled warning below)
pnpm --filter @puddle-code/desktop dist    # package it (dmg/zip/AppImage via electron-builder)
pnpm --filter @puddle-code/desktop test:native-key-release # macOS; requires running UI preview
pnpm --filter @puddle-code/desktop test:native-windows # isolated Electron; requires UI preview
pnpm --filter @puddle-code/desktop test:native-window-transfers # isolated native transfer faults; UI preview
```

Mac desktop builds compile `desktop/native/command-key-up.m` with Xcode command-line
tools and the build-only `node-api-headers` dependency. The universal Node-API
module is unpacked with the app; its AppKit monitor forwards app-local Command
key releases that NSApplication otherwise swallows. The native regression check
uses an isolated UI-only Electron window and real AppKit key events, never a daemon.

The native window check bundles the real main process/preloads with a compile-time
preview host replacement, rejecting CLI library inputs. It uses temporary app data,
never starts a daemon, and intentionally crashes only its own test processes.
Set `PREVIEW_URL` (default `http://127.0.0.1:5186/`); optionally set
`PUDDLE_NATIVE_REPORT` to write idle/editor-work process measurements. See
`docs/acceptance/windows/README.md` for scope and remaining native checks.
`PUDDLE_NATIVE_RECOVERY_ONLY=1` explicitly omits OS focus/fullscreen assertions
while exercising lifecycle and missing-resource recovery; it does not replace
the full native acceptance run.
The full run checks macOS console lock state before launching and requires an
unlocked desktop for focus/fullscreen evidence. It never unlocks the session or
silently substitutes recovery-only acceptance.

The native transfer check uses the same isolated build and `PREVIEW_URL`. Its
test-only IPC interceptor pauses or rejects selected replies around the real
handlers, verifying renderer-crash rollback and observation after a lost commit
reply. It does not require native focus and does not establish OS drag coverage.

For non-disruptive window verification, use `test:windows:headless` with
`PREVIEW_URL` set to a UI-only preview. It runs headless Chromium against the real
window coordinators and renderer components, with synthetic native bridges; it
never launches Electron or moves the OS pointer. Optional case-name arguments
select individual checks. The separate `test:native-*` commands open real windows,
change focus and may enter fullscreen; do not run them while the user is working
on that desktop unless the user explicitly requests those interactive checks.

For manual testing before a release exists: `pnpm build && pnpm build:tarball`, then
`node packages/cli/dist/index.js launch --tarball dist-release/puddled-v*.tar.gz` (or
`launch user@host --tarball …`). The daemon default port is 7434; the CLI serves the
UI at 7433. `launch` backgrounds itself once ready — pass `--foreground` when
developing so the frontend stays attached to your terminal (`puddle list` / `puddle
kill` manage backgrounded ones; `puddle refresh` is kill-then-launch in one step, also
reachable from the UI's connection banner).

> **Never launch `puddled` from inside a coding-agent session** (e.g. a Claude Code terminal, including these dev sessions). The daemon inherits that agent's orchestration env vars — `CLAUDECODE=1`, `CLAUDE_CODE_*` — and passes them to the agents it spawns (PtyManager uses `{...process.env}` by design). A `claude` that sees `CLAUDECODE`/`CLAUDE_CODE_CHILD_SESSION` treats itself as a nested child and **does not write a resumable conversation transcript**, so `--resume` silently fails with "no conversation found" (verified against Claude Code 2.1.209: the identical session persists a transcript with these unset and writes nothing with them set). Start the daemon from a plain shell (systemd/launchd does this in production, so real deployments are unaffected). If a session won't resume during development, check the daemon's env first (`ps eww <pid> | tr ' ' '\n' | grep CLAUDE`).
