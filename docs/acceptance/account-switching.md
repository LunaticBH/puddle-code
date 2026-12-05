# Account switching: acceptance

Status: P1 built (2026-12-05), the rest not started. Design: [`docs/roadmap/account-switching.md`](../roadmap/account-switching.md). Branch: `chat-mode`.

This document records what actually shipped and how it was verified. Each work package updates its row, the automated coverage and the "not tested" list in the same commit as its behaviour.

## Status

| Package | State | How it was verified | Where |
| --- | --- | --- | --- |
| P1 owned-path guard and safe JSON update | done | unit tests in WSL (Linux), see Automated coverage | `agents/accounts/owned-dir.ts`, `agents/accounts/json-file.ts`, the three `settings.json` writers |
| P2 retention floor | not started | | |
| P3 memory-safe store merge | not started | | |
| P4a shared folder, manager, adapter hook, ledger, CLAUDE.md seed and copy | not started | | |
| P4b apply, adopt and reset routes with their schemas | not started | | |
| P5 agents and output-styles copies | not started | | |
| P6 skill links | not started | | |
| P7 settings overlay | not started | | |
| P8 pre-launch apply | not started | | |
| P8b per-repository shared memory | not started | needs a real signed-in account to confirm | |
| P9a limit detection in the runtime owner | not started | | |
| P9b limit observation in the daemon | not started | | |
| P10 session limit badge and notification | not started | | |
| P11a preflight in the daemon | not started | | |
| P11b preflight dialog | not started | | |
| P12 continue prompt and the "Continue on…" label | not started | | |
| P13 status line rate limits | not started | | |
| P14a target selection | not started | | |
| P14b auto-continue coordinator with claim and guards | not started | | |
| P14c owner-level run with two fake accounts | not started | | |
| P15a parity route | not started | | |
| P15b parity panel | not started | | |
| P16 MCP server sync | not started | | |
| P17 task carry-over | not started | | |
| P18 acceptance doc, manual script and "not tested" list | not started | | |

## Claude Code facts

### Confirmed on the installed binary

Claude Code 2.1.303, native Windows build (`claude.exe`), checked 2026-12-05. Each check ran with a scratch `CLAUDE_CONFIG_DIR` that was never signed in and with every `CLAUDE*` and `ANTHROPIC*` variable unset. No account was signed in and no API call was made.

- `claude auth status` prints JSON with `loggedIn` (false here), `authMethod`, `apiProvider`, `projectsDirectory` and `configDirectory`. It exits 0 when logged out.
- `claude mcp add-json --scope user <name> <json>` works with no login and no network. It creates `<config>/.claude.json` and stores the server under the top-level key `mcpServers`, as `{"<name>": {"type": "stdio", "command": ..., "args": [...], "env": {...}}}`.
- `claude mcp remove --scope user <name>` works with no login and leaves `"mcpServers": {}`.
- `claude mcp add-json` takes the JSON only as a command-line argument. `-` for stdin is refused ("Invalid configuration"). A server config with secrets would sit in the process table while the command runs. This is why MCP sync writes `.claude.json` directly (roadmap D4).
- `claude mcp get` and `claude mcp list` both start the server for a health check. They are never used to read configuration.
- A fresh `.claude.json` (never signed in) has the top-level keys `firstStartTime`, `firstStartVersion`, `machineID`, `opusProMigrationComplete`, `sonnet1m45MigrationComplete`, `seenNotifications`, `hasResetAutoModeOptInForDefaultOffer`, `migrationVersion`, `mcpServers` and `userID`.
- `cleanupPeriodDays` in user `settings.json`: 3650, 36500, 1000000 and 99999999999 all load. `0`, `-1` and a string are refused.
- When one key fails validation, Claude drops the whole settings file, including hooks and permission rules. A bad value written by Puddle would also switch off Puddle's own hooks and status line in that account (roadmap D6).
- `claude -p` in a config directory that is not signed in prints "Not logged in · Please run /login" and still creates `projects/<key>` and `sessions/` in that directory.

### Still to confirm

Run each check with `claude --version` recorded, in a scratch `CLAUDE_CONFIG_DIR` under a disposable `HOME` and `PUDDLE_HOME`, from a plain terminal, never from an agent shell. Checks marked "login" need one of the owner's signed-in accounts, so the owner runs them or signs in first.

1. The exact TUI text for a session limit, a weekly limit and the "wrapping up" allowance, and whether Puddle's patterns (`packages/daemon/src/agents/claude-code/index.ts:352`) match each. The docs name `You've hit your session limit`, which the current patterns do not match. (login, an account at its limit)
2. The `StopFailure` payload for a usage limit: the `error` and `error_details` values that reach `puddle-turn.mjs` (`packages/daemon/src/agents/claude-code/control.ts:19`). Auto-continue's trigger depends on it. (login, an account at its limit)
3. Whether Claude's own auto-continue countdown (`Continuing automatically at … · Esc to cancel`) runs inside a Puddle PTY, and whether it fires `Notification` with `quota_auto_resume_*`. (login, an account at its limit)
4. Whether `claude mcp list` shows claude.ai connectors, and under what names. (login)
5. Whether `--settings <file>` merges with user `settings.json` so Puddle's hooks and status line stay in effect, and whether a refused key in that file drops only that file.
6. Whether `autoMemoryDirectory` passed through `--settings` is honoured, and whether Claude writes memory to that per-repository folder on both accounts. P8b depends on this. (login)
7. Whether the `projects/<key>` name is still escaped from the real path of the main repository root for a worktree, and the exact escaping and truncation rule. P8b computes the key. A `claude -p` that is not signed in still creates `projects/<key>`, so this needs no login.
8. Whether Claude Code follows a whole-directory symlink or junction for `agents/` and `output-styles/`, and a per-entry link under `skills/<name>`.
9. Whether `skills/synced/` sync under one account deletes or trashes skills that another account synced, if the two share a `skills/` directory. (login)
10. The default directory name under `tasks/` for a session's list, whether it equals the session id, and whether `todos/` is still written at all. P17 depends on this. (login)
11. Whether a positional prompt after `--resume <id>` is still submitted as the first turn (pinned only at 2.1.208, `index.ts:39-41`). P12 and auto-continue depend on this. (login)
12. Whether `claude -p /usage` output still matches the `Current <label>: <n>% used` lines pinned at 2.1.209 (`packages/daemon/src/agents/claude-code/usage-cli.ts:31`). (login)
13. Whether the status line payload carries `rate_limits.five_hour` and `rate_limits.seven_day` with `used_percentage` and `resets_at` on the installed version. P13 depends on this. (login)
14. Whether a running Claude rewrites `.claude.json`, which would race MCP sync if Puddle wrote it during a live session. The design avoids that case either way. (login)
15. The confirmed facts above came from the native Windows build. Re-check `auth status`, the `mcpServers` key and `cleanupPeriodDays` validation on the Linux build used in WSL.

Dropped from the earlier list: the user-scope MCP key name, whether `claude mcp add-json`, `remove` and `get` need a login or network, whether `claude mcp list` starts servers, the accepted range of `cleanupPeriodDays` and the effect of one refused key, and the JSON shape of `claude auth status`. The confirmed section settles all of them. The earlier list also held checks for typed `/model`, transcript write timing, reading another account's artifact and the claude.ai export. Those belong to the chat-mode phases 2 and 3 and are tracked there.

### Documentation check summary

Checked 2026-12-05 against `https://code.claude.com/docs/en/`. Not run on the binary unless the section above says so.

| Claim | Holds | Pages |
| --- | --- | --- |
| `CLAUDE_CONFIG_DIR` relocates every `~/.claude` path, including `.claude.json`, user `CLAUDE.md`, `skills/`, `agents/`, `output-styles/`, `projects/` and `tasks/` | yes, but whole-directory links are not documented and only `skills/<name>` links are | claude-directory, settings, memory, skills |
| User-scope MCP servers live in `.claude.json` beside account details | yes, key name not stated (confirmed on the binary as `mcpServers`) | mcp, claude-directory, settings-reference |
| `cleanupPeriodDays` defaults to 30, minimum 1, sweeps transcripts, subagents, `file-history/` and `tasks/` but not auto memory, skipped only with `claude -p --bare` | yes, no maximum documented | settings-reference, claude-directory |
| `autoMemoryDirectory` exists, any settings scope including `--settings`, default per project under `projects/<project>/memory/` | yes, project key derives from the git repository | settings-reference, memory, sessions |
| Output styles drop coding instructions unless `keep-coding-instructions: true` | yes | output-styles, settings-reference |
| Subagent transcripts live under `projects/<project>/<session>/subagents/`, resumed by agent id through `SendMessage` | yes, sharing `projects/` between config dirs is not documented | sessions, sub-agents, claude-directory |
| Task lists live in `tasks/`, `todos/` is legacy | partly, the default list name is not documented | claude-directory, interactive-mode |
| claude.ai connectors appear per account with a subscription login and cannot be removed with `claude mcp remove` | yes | mcp |
| `syncClaudeAiSkills` downloads account skills into `skills/synced/`, only `false` is honoured | yes | skills, settings-reference |
| Limit messages name the session, weekly, Opus and Sonnet limits, with a "wrapping up" allowance and Claude's own auto-continue since 2.1.234 | yes, payloads not shown | commands, errors, interactive-mode |
| `StopFailure` with matcher `rate_limit` is the closest hook for a limit | yes, no dedicated limit event | hooks |
| Status line JSON carries `rate_limits.five_hour` and `rate_limits.seven_day` for Pro, Max and Ultra | yes | statusline |
| Subscription logins are for ordinary use of the unmodified Claude Code binary, and third parties may not intermediate credentials | yes | legal-and-compliance |

## Automated coverage

Each package adds its test files, the harness and the result here.

### P1 (2026-12-05, Linux clone in WSL Ubuntu 24.04, Node 22)

- `packages/daemon/test/agents/accounts/owned-dir.test.ts` (11 tests): a directory outside `profilesDir`, the profiles directory itself, a `..` escape, a symlinked config dir (pointing in or out), a symlinked parent that leaves the tree, a missing directory and a regular file are all refused. A planted `settings.json` link to a file outside is refused by `assertNotSymlink` and by `updateJsonFile`, and the outside file stays unchanged. The win32 comparison ignores case and the `\\?\` prefix, tested through the injected platform.
- `packages/daemon/test/agents/accounts/json-file.test.ts` (12 tests): unknown keys survive, a missing file is created with mode 0600, `undefined` from the mutation writes nothing, no temporary file is left, a corrupt file or a non-object aborts without change, the error text and stack hold no file content, `replace` still works for the old writers, a change between read and rename (including a file that appears) reruns the mutation, three contended attempts give up and keep the other writer, and a throwing mutation creates nothing.
- `packages/daemon/test/agents/claude-hooks.test.ts`, new `settings.json writers` block (10 tests): `installStatusHooks`, `installStatusLine` and `installClaudeTurnHooks` replace the file by rename (new inode) and keep unknown keys, and none of them writes through a symlinked `settings.json`. The two daemon writers still replace a corrupt file with their own keys. The turn hook installer aborts on a corrupt file, works without a `hooks` key, and keeps the status hooks and status line when it runs after them.
- `packages/daemon/test/agents/claude-settings-link.test.ts` (4 tests, review fix): importing a config directory whose `settings.json` links to a dotfiles file gives a regular 0600 file with the user's keys plus Puddle's, and the target keeps its bytes. A dangling link imports cleanly. `reconcileConfigDir` repairs an already imported link the same way. A link to a directory is refused and stays a link.
- `packages/daemon/test/agents/accounts/observations.test.ts`, new test (review fix): when `reconcileConfigDir` throws at startup, a warning naming the account is logged and the login flag is still refreshed.
- Neighbours run green: `claude-statusline.test.ts`, `claude-code.test.ts`, `interactive-agents.test.ts`, `accounts/observations.test.ts`, `runtime/execution/provider-status.test.ts`, `opencode-gemini.test.ts`, `http/accounts-routes.test.ts`. `claude-code/native-jobs.test.ts` and `opencode/native-switch.test.ts` skip themselves in this environment.
- `pnpm typecheck` and `pnpm lint` exit 0.

## Manual script

Not ready. The outline is in section 9 of the roadmap. It must not be handed over as written: `scripts/install.sh:590` writes a fixed `~/.config/systemd/user/puddled.service` whose `ExecStart` is `%h/.puddle/bin/current/puddled`, whatever `PUDDLE_HOME` says. On a host that already runs the owner's real daemon, a launch with only a temporary `PUDDLE_HOME` may overwrite that unit, and ports 7433 and 7434 may collide. The run therefore needs a throwaway `HOME` as well as a throwaway `PUDDLE_HOME`, with the real daemon stopped. It happens last, on the `integration` branch, on the owner's Windows machine or in WSL (roadmap D11). P18 makes it safe and fills in the steps:

1. Record `claude --version` and the Puddle commit.
2. Create a test profile with accounts A and B. The owner signs in both.
3. Turn on shared config, add a skill, an agent, an output style, an overlay key and one stdio MCP server, apply, and check parity and each account's view.
4. Check the retention floor in both accounts.
5. Run the connector check.
6. On A, store a memory fact and run one subagent, noting its id.
7. Start a background command and check the preflight lists it, then a detached job that it does not.
8. Continue on B manually and check history, memory, subagent resume, CLAUDE.md, skills, MCP servers and tasks.
9. Turn on auto-continue, run a session to its limit, record the limit text and `StopFailure` payload, and check the automatic switch and continue message.
10. With both accounts exhausted, check one notice and no switching back and forth.
11. Record mismatches here with the Claude version.

## Not tested

Each package lists here what it could not verify and why.

### P1

- Windows. The win32 branch of `isPathWithin` is tested only as a pure function. Real junctions, `realpathSync` on `\\?\` paths and a rename over a file another process holds open (EPERM or EBUSY, which the design leaves to the `integration` branch) were not run.
- The race between the daemon and a runtime owner writing `settings.json` at the same moment. The retry is tested with a writer that lands inside the mutation. The owner process itself still runs the release it was launched from, so live owners from older releases keep the plain writer.
- The three existing writers take only a directory, not `PuddlePaths`, so they do not call `assertPuddleOwnedConfigDir`. Their directories come from the account row as before. New writers in later packages call the guard first.
- A `settings.json` symlink that the repair refuses (a link to a directory, a file over 1 MiB or a `.credentials.json`) keeps the installers throwing. Interactive launches on that account then run with `native_sync: fallback`, so the turn and `StopFailure` hooks are missing. This was reasoned from `runtime/execution/agent.ts`, not run end to end.
- The import repair was tested on the adapter directly, not through `POST /api/accounts`: the route tests use the fake adapter.
