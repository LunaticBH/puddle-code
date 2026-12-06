<!--
Rolling changelog for the NEXT release. Governance lives in CLAUDE.md §"Changelog discipline".
On publish: retitle [Unreleased] to [X.Y.Z] — date, archive a copy to
docs/changelogs/CHANGELOG-vX.Y.Z.md, then reset this file to this template.
Past releases: see docs/changelogs/.
-->

# Changelog

## [Unreleased]

### Frontend

#### Added

- Add "Keep agent transcripts for at least" to Settings → Sessions, a per-profile retention floor in days that syncs between machines.
- Add "Share agent config between accounts" to Settings → Sessions, which turns on one shared CLAUDE.md, set of agents, output styles, skills, settings and per-repository memory for every Claude account of the profile and syncs between machines. It appears only for hosts on application 28.38 or later.
- Badge an agent session in the sidebar when its account reached its usage limit, with a tooltip that points to the session menu's "Continue on…" item. The tooltip names the menu only when the profile has another account of the agent.
- Show what switching accounts would interrupt in the move dialog on hosts with application 28.42 or later: a running turn, the background processes that would stop and the MCP servers that start again. With anything to weigh it offers "Wait", which sends nothing, and "Switch anyway", which sends the reviewed fingerprint. When the daemon finds the review changed, nothing is stopped and the dialog shows the new state instead of sending again. When the host's version cannot be read, the dialog offers Refresh and no confirm, rather than switching without the review.
- Add "Continue on another account at a usage limit" to Settings → Sessions on hosts with application 28.43 or later, a per-host switch for auto-continue, and a "Continue on another account" launch text that syncs between machines.
- Add "Compare accounts" under each agent in Settings → Accounts on hosts with application 28.44 or later. It shows one island per account with its live login state, remaining capacity, transcript retention and the shared config items that need a look, offers "Use shared" and "Make this the shared version" where the daemon accepts them, and has Refresh, "Apply shared config" and "Check connectors". It is read only when opened or refreshed, because each read starts the agent for every account, and an item that changed since it was shown is read again instead of being sent twice. A login, an account added, renamed or deleted, or a profile settings change makes the next opening read afresh.
- Show the target account's remaining capacity, or that it has no subscription login, in the "Continue on <account>?" dialog on hosts with application 28.44 or later.
- Offer "Make this the shared version" for a Claude account's own MCP servers in "Compare accounts", and list shared MCP servers that have not reached an account yet.
- Keep a session tab's chat or terminal view in the layout (protocol 28.46), and keep the terminal of a pane's chat tab attached while it is hidden, so it is ready the moment it is shown. A native clear, resume or fork opens the new tab in the same view, taken from the focused pane, even when the new tab opens in another project.
- Add a Chat and Terminal toggle to Claude Code session tabs on hosts with application 28.46 or later, visible on the tab without a hover, with the ⌃⌥C hotkey and a palette entry. The hotkey is taken only on a tab with a chat, so elsewhere the key still reaches the shell, editor or field. The terminal stays attached behind the chat and comes back unchanged. Headless sessions get a read-only chat, and the chat shows no conversation yet.
- Add "Claude Code sessions open in" to Settings → Appearance for tabs that have not been switched by hand. It opens the terminal until the chat shows the conversation.

#### Changed

- Rename the session menu's "Move to account…" item to "Continue on…" for every agent session, and title its dialog "Continue on <account>?", so the menu always reads as the limit notification names it.
- Conserve SSH bandwidth with verified helper reuse, compressed helper and installer uploads and local tunnel health checks; allow faster JSON reads after measured high throughput.

#### Fixed

- Group identical WebSocket errors into a single notification.
- Fit terminal grids when a workspace divider drag ends so Codex and other terminal apps keep their screen stable while the divider moves.
- Leave a character typed with AltGr to the focused editor, terminal or field instead of reading it as a ⌃⌥ shortcut, since Windows reports AltGr as Ctrl+Alt.
- Stop a hidden terminal that was never shown from shrinking the shared PTY to xterm's default grid when it attaches, on hosts with application 28.46 or later. It now observes until it is fitted, and shows the screen at the PTY's own size meanwhile.

### Daemon

#### Added

- Raise every Claude account's `cleanupPeriodDays` to the profile's `transcriptRetentionDays` floor (default 3650 days, protocol 28.37) at account creation, at startup and when the setting changes, so Claude's transcript cleanup in one account no longer deletes the conversation store all accounts share. A higher whole number is left alone, and a value Claude 2.1.303 would refuse is replaced, since one refused key disables the whole settings file.
- Add the profile setting `sharedAgentConfig` (off by default, protocol 28.38). Turning it on, or the first apply that creates the shared folder, seeds `profiles/<id>/shared/claude-code/CLAUDE.md` once with the standing rules and copies it into every Claude account of the profile, again for each new account and at startup. A copy changed inside one account is left alone, even when the change lands while Puddle is replacing it, and nothing is ever deleted.
- Add `POST /api/profiles/:id/shared-config/apply`, `/adopt` and `/reset` (protocols 28.39 and 28.40) to apply the shared agent folder to every account now, make one account's copy the shared version, or overwrite one account's copy with the shared version. Replies name items, states and digests only, never file content. A file that changes during the action, or no longer holds the digest the owner reviewed, is kept and the action refused.
- Share Claude user subagents and output styles between the accounts of a profile while shared agent config is on: each `*.md` in `profiles/<id>/shared/claude-code/agents/` and `output-styles/` is copied into every Claude account under the same ledger as `CLAUDE.md`. A copy removed from the shared folder is removed from accounts that still hold the version Puddle wrote, and an account's own or edited files are never touched, even when they are identical to the shared one. An unreadable `agents/` or `output-styles/` folder is reported as a conflict without stopping `CLAUDE.md` from syncing.
- Share Claude skills between the accounts of a profile while shared agent config is on: each folder in `profiles/<id>/shared/claude-code/skills/` is linked into every Claude account as `skills/<name>` (a junction on Windows). `skills/synced/`, `skills/.trash/` and an account's own skill with the same name are never touched, and removing a shared skill unlinks only the links Puddle made, leaving the skill's files in place. On Windows and macOS a shared skill renamed only in case keeps its link, and an entry Puddle moved aside and could not put back is reported as a conflict.
- Merge `profiles/<id>/shared/claude-code/settings.json` into every Claude account's `settings.json` by top-level key while shared agent config is on. A value changed in one account is left alone, a key dropped from the overlay is removed only where Puddle wrote it and nobody changed it since, and Puddle's own hooks and status line are never touched. The apply route refuses an overlay that sets `hooks`, `statusLine` or `cleanupPeriodDays`, or a value Claude is known to reject, with 400 `invalid_shared_config` and writes nothing.
- Raise the transcript retention floor and apply the profile's shared agent config to the launching account before every agent create, resume, runtime restart and migrate. A launch whose floor cannot be confirmed is refused with 409 `retention_unconfirmed` before anything changes, and a failed shared config apply starts the session anyway with a warning notice.
- Give every Claude account of a profile one auto memory per repository while shared agent config is on: each launch and resume passes a per-launch settings file whose `autoMemoryDirectory` points at `profiles/<id>/shared/claude-code/memory/<key>`, where `<key>` is Claude's name for the main repository root. The first use copies the repository's existing memory from the conversation store, never moving or overwriting a file, and the settings overlay may no longer set `autoMemoryDirectory`. The file also carries `cleanupPeriodDays`, never lower than the floor or a value the account or project already sets. Startup removes the file of a session that was deleted, archived or moved to another account. Confirming that Claude honours the file needs a signed-in account.
- Record each usage limit a runtime owner reports in a new `runtime_limits` table (migration 053), with its session, segment and source, and mark it cleared when the owner drops it.
- Report the current usage limit of an agent session as `limit_reached_at` on the sessions list and detail (protocol 28.41), from the open limit of the owner serving it on the session's own account, and say "Usage limit reached. Choose Continue on… in the session menu to switch accounts." in the session's notification instead of the conversation preview. A profile with no other account of the agent gets "Usage limit reached." instead, so the notification never names an action the menu lacks.
- Add `GET /api/sessions/:id/migrate/preflight` (protocol 28.42), which says whether a turn is running and lists the processes under the session's terminals that switching accounts would end, marking configured MCP servers, which restart on the other account. `POST /api/sessions/:id/migrate` takes the preflight's `expected_preflight` fingerprint and answers 409 `migration_review_changed`, stopping nothing, when what the switch would interrupt changed. Windows hosts report the processes as not checked. Listed commands have tokens, passwords, keys and URL credentials replaced by `[redacted]`, and MCP servers show only their executable's name. A process that has just started never counts as long-running, including when `ps` reports its age wrapped to millions of days (procps-ng 4.0.4 on Ubuntu 24.04).
- Add auto-continue, off by default (profile setting `autoContinue`, protocol 28.43): when a session's owner reports a usage limit from the turn-failure hook or the status rows and its turn has ended, move it to the profile's account with the most remaining capacity and send it the profile's `autoContinueTemplate` message. It never acts on a plain screen match, never stops a background command (any `process` entry, or a process table it cannot read, refuses with one notice), switches a session at most once per 30 minutes and three times a day, and records each decision in a new `auto_continue_attempts` table (migration 054) before acting, so a restart never repeats a switch.
- Add `GET /api/profiles/:id/parity?agent=<id>` (protocol 28.44), which reports for each account of an agent in a profile its live login state, its usage windows and remaining capacity, its effective transcript retention and the state of every shared config item, names and digests only. Add `POST /api/profiles/:id/parity/connectors`, which lists each logged-in account's claude.ai connectors only on request, since `claude mcp list` starts every configured MCP server, and says which connectors each account lacks. Nothing starts Claude for an account before its retention floor is confirmed, and one account's failed check never hides the others. A login check that times out or gives no readable answer is reported as failed, not as logged out.
- Share Claude user-scope MCP servers between the accounts of a profile while shared agent config is on: the servers in `profiles/<id>/shared/claude-code/mcp.json` are merged by name into the `mcpServers` key of each account's existing `.claude.json`, only while no session and no login, usage or connectors check of Puddle's own runs on that account, and otherwise at the next launch there. Every other key of `.claude.json` is kept as it was, a missing one is never created, one over 16 MiB is reported as blocked and not read, servers the account added itself are left alone, and "Make this the shared version" adds one of them to `mcp.json`. No `claude` command runs, and reports name servers only.
- Carry a Claude session's task list (`tasks/<session id>/`, and legacy `todos/` files) into the target account when it moves to another account, after the source has stopped and before the session resumes. Nothing is moved or deleted in the source, a newer file in the target is kept, and a list that cannot be carried raises one warning while the move goes on. On a move back to an account the session used before, a task deleted meanwhile is removed there too, when Puddle's record shows the leftover file unchanged since the last move. Any other target list with tasks the source lacks is left as it was. Links on the way to the list are never followed. The task list's location was read from the Claude Code 2.1.303 binary and is not yet confirmed with a signed-in account, so this carry-over is unconfirmed until then.
- Add `GET /api/sessions/:id/transcript` (protocol 28.45), which returns one bounded page of a Claude session's chat history: the newest with no cursor, older with `before`, newer with `after`, at most `limit` entries (1 to 200, default 50) in a reply of at most 256 KiB, with the placement's switch, account switch and resume markers. It reads only a transcript whose real path lies in Puddle's profiles folder. Errors are 404 `transcript_unsupported` and `transcript_unavailable`, 409 `transcript_cursor_stale`, 503 `transcript_busy` and 400 for a malformed cursor or query. The route is local and SSH only.
- Accept an observe attach on the WebSocket (protocol 28.46): `{t: 'attach', session, term, observe: true}` with no size replays the terminal with the PTY's size when known and never resizes the PTY, on the legacy path and through an independent owner. An observer answers device queries only when no sized viewer is attached. Remote devices may observe.

#### Changed

- Check a continue target's login with `claude auth status` in the usage probe's scrubbed environment, so an API key in the daemon's environment no longer makes an account without a subscription login look like a target.

#### Fixed

- Merge an account's conversation directory into the shared store recursively, so its `memory/` and subagent transcripts are no longer deleted when another account already shares the same project, and keep both copies of a file that differs, renaming the incoming one with the account label.
- Link an account to the shared conversation store before merging its directory in, so the agent's writes during the merge land in the shared copy and a merge that fails is finished at the next startup instead of splitting the conversation.
- Keep the longer of two copies of a file when one only extends the other, so a transcript continued under one account keeps its newest history, and keep a differing Claude transcript copy under a name the conversation list and recovery never read as a conversation.
- Refuse an invalid profile settings change with 400 instead of an internal error.
- Refuse a duplicate account label before touching the filesystem, so the 409 no longer deletes (or, on import, overwrites) the existing account's config directory, and give an account created under a renamed account's old label its own directory instead of sharing that account's login and settings.
- Write each Claude account's `settings.json` atomically, rerun the change when another writer got there first, and never follow a symlinked `settings.json` out of the account folder.
- Import a Claude config directory whose `settings.json` is a symlink (for example into a dotfiles repository) by writing a regular copy into the account folder, and repair accounts imported earlier the same way at startup.
- Keep refreshing an account's login state at startup when preparing its config directory fails, and log the failure.
- Create the empty shared `agents/`, `output-styles/` and `skills/` folders on the next apply for a profile that turned shared agent config on before they existed.
- Keep terminal input, resizing and attachment available during scheduled release cleanup.

### Runtime

#### Added

- Pass the per-launch Claude settings file the daemon wrote for a session with `--settings`, so owners launched from this release use the shared per-repository memory folder.
- Detect a usage limit inside the runtime owner, from limit text in the agent's output or from a Claude `StopFailure` turn failure classified as a rate limit, and keep it as one condition that clears on the next turn, a conversation switch or a stop. A second limit in the same session is detected again. The owner reports the condition in its state with the `limit_events: 1` capability and announces each change, without a runtime protocol bump.
- Recognise Claude Code's `You've hit your session limit`, `weekly limit`, `Opus limit` and `Sonnet limit` messages as usage limits, read from the 2.1.303 binary.
- Record the five-hour and weekly rate-limit windows (used percentage and reset time) from Claude's status line payload in each account's status snapshot, for owners launched from this release. The window shape was read from the 2.1.303 binary. Nothing shows them yet.

#### Fixed

- Keep the user's settings when installing Claude turn hooks at launch: a missing `hooks` key or `settings.json` no longer fails the launch, and the file is replaced atomically.
