# Phase 4 acceptance — terminal links, open-in-editor (manual, real browser)

SPEC §14 Phase 4 acceptance, run by hand against the built daemon with a real
git repo and a real logged-in claude-code account. The pure logic (path-
candidate regex, the resolve-validation cache, wrapped-line assembly,
`editorDeepLink`, host precedence, `?host=` parsing) is unit-tested in CI;
the isolated Playwright `terminal-interactions` suite also exercises real xterm
hover/click, native copy events and delayed OSC replies. Real-agent behaviour
and the machine’s `vscode://`/`cursor://` handlers remain manual checks here.

Setup (plain shell only; see [connection authority acceptance](../host/connection-authority.md)):

```sh
pnpm build
export PUDDLE_HOME=$(mktemp -d)
node packages/daemon/dist/index.js &
node packages/cli/dist/index.js launch --foreground --no-upgrade
```

**Start the daemon from a plain shell, not from inside this (or any) coding-agent
session.** `puddled` inherits `CLAUDECODE`/`CLAUDE_CODE_*` from its parent
process and passes them to every agent it spawns (`PtyManager` uses
`{...process.env}` by design); a `claude` that sees those vars treats itself
as a nested child and does not write a resumable conversation transcript, so
sessions in this script would silently fail to resume (see CLAUDE.md). If a
session won't resume, check the daemon's env first
(`ps eww <pid> | tr ' ' '\n' | grep CLAUDE`).

Create a profile, a project against a real git repo, and add + log in a real
claude-code account. Start a session so there's a live worktree and terminal
to test against. VS Code and/or Cursor should be installed locally (with
their CLI-registered URL scheme handlers — the normal state after a regular
install on macOS) so the open-in-editor links have somewhere to land.

1. **Terminal link surface.** Ask the agent to print, in one message: a real
   file path with a line and column (`src/<file>:<line>:<col>` — pick a file
   that actually exists in the worktree), a path to a file that does not
   exist (e.g. `nope.ts`), prose that merely looks path-shaped (`e.g.` or
   `3.14`), and a plain URL (`https://example.com`).
2. **URL links.** Hovering the printed URL underlines it. Both a plain click
   and a cmd/ctrl+click on it open it in a new browser tab (both gestures —
   the web-links handler covers both).
3. **File-path validation.** Hovering the real `src/<file>:<line>:<col>` path
   underlines it only once `/resolve` confirms it exists (briefly
   un-underlined the instant it's printed, then underlined) — hovering the
   nonexistent path or the path-shaped prose never underlines, no matter how
   long you hover.
4. **Open at line/column (AT — SPEC §14).** cmd/ctrl+click the real path:
   a Monaco tab opens at that exact line and column. A **plain** click on
   the same path does not open the editor — terminal text selection still
   works normally.
5. **Wrapped long path.** Narrow the terminal (resize the window or the
   sidebar) until a long real path soft-wraps across two rows: hovering EITHER
   row underlines the whole logical path spanning both rows, and cmd/ctrl+
   click from either row still opens it at the right line. Repeat with output
   that inserts a newline exactly at the right edge (a terminal-rendered hard
   wrap): it behaves the same way. Repeat with two-space continuation indentation,
   a small unused right gutter, a break immediately after a directory separator,
   and wide Unicode characters before the path. All portions must open the full
   file at the requested line/column, even if a shorter directory prefix exists.
6. **Login terminal.** Open a login terminal for an account (Settings →
   Accounts → an account's login flow). A URL printed there still underlines
   and opens on click; a file path printed there does NOT underline on hover
   (a login PTY has no worktree to resolve against).
7. **Hover flood.** Print a screen full of plausible-looking paths (a `find`
   of the repo works) and hover across all of them in quick succession: the
   UI stays responsive and the daemon doesn't stall (concurrency cap +
   caching on `/resolve`).
8. **Open in VS Code — local.** From the session's `⋯` menu, click
   **Open in VS Code**: the OS hands off to VS Code, which opens the exact
   worktree directory (`vscode://file/<worktree_path>`, no ssh-remote form,
   since no SSH host is configured). Repeat for **Open in Cursor**
   (`cursor://file/<worktree_path>`).
9. **Open in editor — SSH form + host precedence.** In Settings → Terminal &
   editor, set "SSH host for editor links" to `user@devbox` (any placeholder
   host — nothing needs to actually resolve for this check, you're only
   confirming the emitted URI). Click **Open in VS Code** again: the OS
   receives `vscode://vscode-remote/ssh-remote+user@devbox/<worktree_path>`
   this time (check via the OS's "open with" prompt, or watch what VS Code
   tries to connect to). Clear the setting, add `?host=user@devbox` to the
   browser's address bar, and reload: the param disappears from the address
   bar immediately (captured, not left dangling in history) and the next
   **Open in VS Code** click uses the same ssh-remote form — the stored
   `?host=` value substitutes for the now-empty client setting.
10. **Missing worktree.** Archive or otherwise put a session into a
    `worktree_missing` state (or simulate by removing the worktree directory
    on disk and reloading): the session menu no longer shows **Open in VS
    Code** / **Open in Cursor** at all.
11. **Copy an application-owned selection over SSH.** Use an updated host daemon
    and a newly started or resumed Codex process (the adapter environment cannot
    change inside an already-running process). Keep the UI on a different
    machine, and exercise a host where native clipboard copying succeeds but
    the supervised daemon has no inherited `SSH_TTY` or `SSH_CONNECTION`.
    In the Codex session, drag normally (without Shift/Option), then press Ctrl+C or Command+C.
    Paste into a local text field: the first press must copy the selected text
    to the client. Repeat with desktop **Edit → Copy**, and with a forced local
    Shift/Option-drag selection. Highlighting alone and returning to the session
    must not overwrite the browser clipboard. With no selection, Ctrl+C must
    still interrupt; Command+C must not interrupt. Deny browser clipboard access
    and confirm a failed copy is visible and can be retried after granting access.
    Codex 0.157.1 may still report **Copied … chars to host clipboard** when it
    also emits OSC 52; verify the client's pasted text, not that notice. A test
    with the UI and agent on one machine can falsely pass via the native clipboard.

Record any UI/daemon mismatches found here as issues; adapter corrections
belong in the affected agent's adapter under `packages/daemon/src/agents/`.
