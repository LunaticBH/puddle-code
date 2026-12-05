# Account switching: acceptance

Status: P1, P2, P3, P4a, P4b, P5, P6, P7, P8, P8b, P9a, P9b and P10 built (2026-12-05), the rest not started. Design: [`docs/roadmap/account-switching.md`](../roadmap/account-switching.md). Branch: `chat-mode`.

This document records what actually shipped and how it was verified. Each work package updates its row, the automated coverage and the "not tested" list in the same commit as its behaviour.

## Status

| Package | State | How it was verified | Where |
| --- | --- | --- | --- |
| P1 owned-path guard and safe JSON update | done | unit tests in WSL (Linux), see Automated coverage | `agents/accounts/owned-dir.ts`, `agents/accounts/json-file.ts`, the three `settings.json` writers |
| P2 retention floor | done | unit and route tests in WSL (Linux), see Automated coverage | `claude-code/retention.ts`, `claude-code/settings-rules.ts`, `agents/accounts/retention.ts`, account and profile routes, `AccountObservations`, Settings → Sessions |
| P3 memory-safe store merge | done | unit tests in WSL (Linux), see Automated coverage | `sessions/conversation-share.ts` (`mergeDirInto`) |
| P4a shared folder, manager, adapter hook, ledger, CLAUDE.md seed and copy | done | unit and route tests in WSL (Linux), see Automated coverage | `agents/accounts/shared-config.ts`, `agents/accounts/shared-files.ts`, `claude-code/shared-config.ts`, `claude-code/shared/standing-rules.ts`, account and profile routes, `AccountObservations`, Settings → Sessions |
| P4b apply, adopt and reset routes with their schemas | done | route, unit and schema tests in WSL (Linux), see Automated coverage | `http/routes/profiles.ts`, `agents/accounts/shared-config.ts`, `agents/accounts/shared-files.ts`, `claude-code/shared-config.ts`, `shared/src/api/agents/shared-config.ts` |
| P5 agents and output-styles copies | done | unit tests in WSL (Linux), see Automated coverage | `agents/accounts/shared-files.ts` (`listManagedFolder`, removal), `claude-code/shared-config.ts` |
| P6 skill links | done | unit tests in WSL (Linux), see Automated coverage | `agents/accounts/link-dir.ts`, `agents/accounts/shared-links.ts`, `agents/accounts/shared-files.ts` (ledger `links`), `claude-code/shared-config.ts` |
| P7 settings overlay | done | unit and route tests in WSL (Linux), see Automated coverage | `agents/accounts/shared-keys.ts`, `claude-code/shared-settings.ts`, `claude-code/shared-config.ts`, `agents/accounts/shared-config.ts` (`checkProfile`), `http/routes/profiles.ts` (apply) |
| P8 pre-launch apply | done | unit tests in WSL (Linux), see Automated coverage | `sessions/pre-launch.ts`, `sessions/service.ts` (create, resume, migrate), `sessions/migration/service.ts`, `agents/accounts/shared-config.ts` (`SharedApplyContext`), `daemon.ts` |
| P8b per-repository shared memory | done, needs a real signed-in account to confirm | unit and owner tests in WSL (Linux), see Automated coverage. Nothing run on the binary | `claude-code/launch-settings.ts`, `claude-code/index.ts` and `headless.ts` (`--settings`), `claude-code/settings-rules.ts`, `claude-code/shared-settings.ts`, `agents/accounts/shared-config.ts` (`prepareLaunch`), `sessions/pre-launch.ts`, `sessions/service.ts`, `runtime/execution/agent.ts` |
| P9a limit detection in the runtime owner | done, reported to the daemon since P9b. Patterns need a real limit screen to confirm | unit, in-process and owner-process tests in WSL (Linux), see Automated coverage. Patterns read from the strings of the 2.1.303 binary, nothing run | `pty/status-detector.ts` (`rearmLimit`), `runtime/execution/agent.ts`, `runtime/state/limit.ts`, `runtime/host.ts` (`limitCondition`), `agents/adapter.ts` (`limitFailure`), `claude-code/index.ts` |
| P9b limit observation in the daemon | done. P10 reads the rows, P14b will act on them | schema, unit, scripted-owner and owner-process tests in WSL (Linux), see Automated coverage | `shared/src/runtime/protocol.ts` (`runtimeLimitSchema`, `limit`, `limit_events`, `limit-state`), `runtime/host.ts`, `runtime/execution/agent.ts`, `db/migrations/053-runtime-limits.ts`, `db/stores/runtime-limits.ts`, `runtime/controller/reconcile.ts` |
| P10 session limit badge and notification | done. Needs a real limit to confirm end to end | schema, store, notification and browser fixture tests in WSL (Linux), see Automated coverage | `shared/src/api/agents/sessions.ts` (`limit_reached_at`), `db/stores/sessions.ts` (`LIMIT_REACHED_AT`), `sessions/notification-content.ts`, `runtime/controller/notifications.ts`, `workspace/sessions/sidebar/SessionRow.tsx`, `workspace/sessions/SessionActions.tsx` |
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

1. The exact TUI text for a session limit, a weekly limit and the "wrapping up" allowance, and whether Puddle's patterns (`CLAUDE_LIMIT_TEXT` in `packages/daemon/src/agents/claude-code/index.ts`) match each. Since P9a they match the texts found as strings in the 2.1.303 binary (`Usage limit reached` with its suffixes, `You've hit your session limit`, `weekly limit`, `Opus limit`, `Sonnet limit`, `You're out of extra usage`), but none was seen on a real limit screen. (login, an account at its limit)
2. The `StopFailure` payload for a usage limit: the `error` and `error_details` values that reach `puddle-turn.mjs` (`packages/daemon/src/agents/claude-code/control.ts:19`). Auto-continue's trigger depends on it. The 2.1.303 binary's strings show `error` is one of a fixed set that includes `rate_limit` (also used for a transient 429), with an optional `error_details` message. The hook forwards `error_details || error`, so a usage limit whose details text holds neither `rate_limit` nor a limit text would not be classified. (login, an account at its limit)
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

### P2 (2026-12-05, Linux clone in WSL Ubuntu 24.04, Node 22)

- `packages/daemon/test/agents/claude-retention.test.ts` (12 tests): a fresh config dir gets 3650 with its status line and hooks intact, a lower value is raised and other keys kept, a higher value is left alone byte for byte, the given floor is used, a value Claude would refuse (0, negative, string, fraction, null) is replaced, a floor Claude would refuse throws and writes nothing, a corrupt file aborts unchanged, the boot reconcile's repair of a corrupt file still ends with the floor, an imported low value is raised while the source stays as it was, and a symlinked `settings.json` is refused. The rules table accepts 1 to 99999999999 and refuses 0, negative numbers, strings, fractions, null and infinity, and reports an unknown key as not validated.
- `packages/daemon/test/agents/accounts/observations.test.ts`, 5 new tests: at startup the floor runs after reconcile and before the login check with the profile's value, it runs even when the binary is missing and not on login exits, a failed reconcile still gets the floor and the login check, a failed floor is logged by account and the login is still checked, and a config dir outside the profiles tree is never written.
- `packages/daemon/test/http/accounts-routes.test.ts`, 5 new tests with the real Claude adapter: the profile's floor is on disk when `backfillAccount` runs, for a fresh directory and for an import, an account whose floor cannot be written is refused and its new directory removed, and `GET /api/accounts/:id/usage` raises the floor before the usage probe and skips the probe when the floor cannot be confirmed.
- `packages/daemon/test/http/profile-settings-routes.test.ts` (4 tests, new): a changed floor reaches every Claude account of the profile and no other, raising only, an out-of-range value is a 400 `invalid_request` with nothing written, an unrelated change leaves account files alone, and an account outside the profiles tree is skipped and logged while the others are updated.
- `packages/shared/test/api.test.ts`: protocol 28.37, the default of 3650 and the 1 to 36500 whole-number range.
- `packages/web/test/lib/settings/settings-sync-manifest.test.ts`: the setting is exported with the Sessions group.
- Neighbours run green: `claude-code.test.ts`, `claude-hooks.test.ts`, `claude-statusline.test.ts`, `claude-settings-link.test.ts`, `accounts/` (owned-dir, json-file), `interactive-agents.test.ts`, `opencode-gemini.test.ts`, `runtime/execution/provider-status.test.ts`, `runtime/controller/session-controls.test.ts`, `runtime/lifecycle/launcher.test.ts`, `sessions/session-service.test.ts`, `sessions/migration/service.test.ts`, `test/db/`, `integration/e2e.test.ts`, the rest of `web/test/lib/settings/`.
- `pnpm typecheck` and `pnpm lint` exit 0.

### P3 (2026-12-05, Linux clone in WSL Ubuntu 24.04, Node 22)

- `packages/daemon/test/sessions/conversation-share.test.ts`, new `memory-safe merge` block (6 tests, all seen failing before the change): two real `memory/` directories, including a nested one, merge recursively when a sibling's real dir is folded in during adoption. A differing `MEMORY.md` keeps the canonical copy and adds the incoming one as `MEMORY.work.md`, while an identical file is kept once. A renamed copy never overwrites an earlier one (`MEMORY.a-b-2.md`), and an account label with `/` becomes a safe file name. Subagent directories of one session merge. A fresh real dir written under an account whose link went missing is folded into the existing canonical dir without loss on adoption. A file in place of a directory keeps both entries.
- The 9 existing tests in that file stay green.
- Neighbours run green: `http/accounts-routes.test.ts`, `integration/e2e.test.ts`, `sessions/migration/service.test.ts`, `agents/claude-code.test.ts`.
- `pnpm typecheck` and `pnpm lint` exit 0.

### P3 review fixes (2026-12-05, Linux clone in WSL Ubuntu 24.04, Node 22)

- `conversation-share.test.ts`, 4 new tests in the `memory-safe merge` block, all seen failing before the change: an incoming `refA.jsonl` that extends the canonical one replaces it and leaves no copy, and an incoming one that is a prefix is dropped. The adapter's `conflictName` names a differing copy (`refA.jsonl.work.conflict`) and a null answer keeps the default name. When the merge fails halfway (a staged `memory/` made unreadable with mode 000), the account is already a link to the canonical dir and boot reconcile finishes the merge from staging. The test skips itself when run as root.
- `conversation-share.test.ts`, new `merge with symlinks` block (3 tests, written after the code and passing at once, since they pin behaviour that already held): two links with the same target are kept once, a link with a different target is kept as `shared.work`, and a link to an outside directory where the canonical side has a real `memory/` is kept as `memory.work`. In each case the link targets keep their files and contents.
- `agents/claude-code.test.ts`: the catalogue lists only UUID-named transcripts (`<uuid>.work.jsonl` and `notes.jsonl` are skipped), and `conflictName` returns `<name>.jsonl.<tag>.conflict` for a transcript and null otherwise. The startup-only transcript test now uses a UUID name.
- `agents/claude-code/transcript-io.test.ts`: ref recovery skips a newer `<uuid>.work.jsonl` with a matching cwd and never opens it.
- Neighbours run green: `agents/claude-code/` (all files), `http/accounts-routes.test.ts`, `sessions/migration/service.test.ts`, `sessions/conversation-catalogue.test.ts`, `integration/e2e.test.ts`. The usage test `invalidates replacement, same-size rewrite…` in `transcript-io.test.ts` fails about one run in three, with or without this change (seen failing on the unchanged tree too). It touches neither the merge nor ref discovery.
- `pnpm typecheck` and `pnpm lint` exit 0.

### P4a (2026-12-05, Linux clone in WSL Ubuntu 24.04, Node 22)

- `packages/daemon/test/agents/accounts/shared-config.test.ts` (20 tests, new): the seed is 4505 bytes with the pinned sha256 and no CR. `paths.profileSharedDir` is `profiles/<id>/shared/<agent>`. Turning shared config on seeds the standing rules, and turning it on again never replaces an owner edit or writes through a planted link. No folder is made for an agent without the hook. The copy reaches every Claude account of the profile and no other, with its digest in `puddle-shared.json`. Nothing is written while the setting is off or for an agent without the hook. A deleted copy is repaired. An owner edit of the shared file reaches copies that still match the ledger. A copy edited in the account, or one the account had before Puddle managed it, is left alone and reported as `local_change`, and inspect reports the same without writing. A copy that already matches is recorded without a rewrite. Removing the shared file keeps the copies and reports `extra`. A planted account link is reported as `conflict` and never followed. A corrupt ledger aborts that account with nothing written. An account outside the profiles tree is skipped and logged while the others are written, and a symlinked shared folder is refused.
- `packages/daemon/test/http/accounts-routes.test.ts`, 3 new tests with the real Claude adapter: a new account gets the shared copy after `backfillAccount`, nothing is copied while the setting is off, and a shared config that cannot be applied is logged and the account is still created (201).
- `packages/daemon/test/agents/accounts/observations.test.ts`, 3 new tests: at startup shared config runs after reconcile and the floor and before the login check, only at startup and not on login exits, and a throw there is logged while the login is still checked.
- `packages/daemon/test/http/profile-settings-routes.test.ts`, 3 new tests: turning the setting on seeds the folder and copies it into every Claude account of the profile and no other, a PATCH while it stays on does nothing more and turning it off leaves the copies, and a non-boolean value is a 400 with nothing written.
- `packages/shared/test/api.test.ts`: protocol 28.38 and the `sharedAgentConfig` default of false, booleans only.
- `packages/web/test/lib/settings/settings-sync-manifest.test.ts`: the setting is exported with the Sessions group.
- Each new test was seen failing first: the manager tests by the missing module, the shared schema and manifest tests by assertion, and the route, startup and PATCH tests with the call sites reverted (7 failing). The negative cases (setting off, non-boolean) pass either way.
- Neighbours run green: `agents/accounts/` (all files), `agents/claude-code.test.ts`, `agents/claude-retention.test.ts`, `sessions/conversation-share.test.ts`, `http/app.test.ts`, the rest of `web/test/lib/settings/`.
- `pnpm typecheck` and `pnpm lint` exit 0.

### P4b (2026-12-05, Linux clone in WSL Ubuntu 24.04, Node 22)

- `packages/daemon/test/http/shared-config-routes.test.ts` (14 tests, new), with the real Claude adapter and a fake agent without hooks. Every 200 reply is parsed with the shared schema and checked to hold none of the file text. Apply copies the shared `CLAUDE.md` into every Claude account of the profile, not into another profile's or the fake agent's, and reports each with `in_sync` and `changed`. Apply leaves a local change alone and reports it, and an account with a corrupt ledger gets an error and no items while the others are written. Adopt makes one account's copy the shared file and carries it to an account still matching its ledger, while a third account's local change stays. Adopt creates the shared file when the folder has none. Adopt refuses an account with no copy (409 `shared_item_absent`) and a symlinked account copy (409 `shared_item_conflict`, the link untouched). Reset overwrites one account's local change, leaves the other accounts alone and records the ledger, so a later apply reports it in sync without writing. Reset refuses when the shared file is gone (409 `shared_item_absent`). For both: an unknown category or a missing name is 400, and an account of another profile, an unknown account, an account of an agent without hooks, `../CLAUDE.md`, `.credentials.json` and a category the adapter does not manage are 404, with nothing written. All three routes answer 409 `shared_config_off` while the setting is off and create no shared folder. An unknown profile is 404.
- `packages/daemon/test/agents/accounts/shared-files.test.ts`, 3 new tests: reset keeps a write to the account copy that lands after the checks and refuses as `changed`, adopt keeps an owner edit of the shared file that lands meanwhile, and both abort on a corrupt ledger without writing.
- `packages/shared/test/shared-config.test.ts` (3 tests, new): the category and state lists, the item request (unknown category, id 0, string id, empty or 256-character name and a missing name refused), and a report that parses while an item with an added `content` field does not.
- `packages/shared/test/api.test.ts`: protocol 28.39.
- Seen failing first: the route tests with 404 from the missing routes (13 of 14, the unknown-profile test passes either way), the schema tests by the missing exports and the version assertion. The two race tests in `shared-files.test.ts` were written after the code. They were seen failing with the backup comparison in `swapIn` switched off, together with the existing P4a race test, and pass with it restored.
- Neighbours run green: `agents/accounts/` (all files), `http/profile-settings-routes.test.ts`, `http/accounts-routes.test.ts`, `http/app.test.ts`, `agents/claude-code.test.ts`, `agents/claude-retention.test.ts`, `shared/test/protocol.test.ts`, `web/test/settings/shared-agent-config.test.ts`, `web/test/lib/settings/`. 18 files, 186 tests.
- `pnpm typecheck` and `pnpm lint` exit 0.

### P5 (2026-12-05, Linux clone in WSL Ubuntu 24.04, Node 22)

- `packages/daemon/test/agents/accounts/shared-config.test.ts`, new `agents and output-styles copies` block (15 tests) with the real Claude adapter. Turning shared config on creates empty `agents/` and `output-styles/` folders. Each shared agent and output style reaches every account with its digest in the ledger under `agents/<file>` or `output-styles/<file>`, and inspect reports them `in_sync`. An owner edit of a shared agent reaches a copy that still matches the ledger. Removing a shared file shows `extra` on inspect with nothing written, then the apply removes copies that match the ledger, drops their entries, keeps the `CLAUDE.md` entry and reports nothing on the next pass. A copy edited in the account stays when its shared file is removed (`extra`) and when the shared file changes (`local_change`, ledger unchanged). The account's own `agents/mine.md`, a same-named `reviewer.md` and a `notes.txt` stay untouched, reported as `extra` and `local_change` and never recorded. Hidden and non-Markdown shared files are ignored. A symlinked account `agents/` or shared `agents/` is one `conflict` item named `agents/`, and nothing is written into or read through it. A shared folder made before P5 (no `agents/` or `output-styles/`) applies cleanly. Adopt of an account's own agent creates the shared `agents/` folder and file and carries it to another account. Reset restores an output style's local change. Names that are not a listed item (`agents/../CLAUDE.md`, `CLAUDE.md` under `agents`, an agent under `output_styles`) return null.
- `packages/daemon/test/agents/accounts/shared-files.test.ts`, new `removing an account copy during a concurrent write` block (3 tests): an edit injected at the first rename is moved back, reported `extra` and its ledger entry kept. A copy nobody touched is removed and its entry dropped. A file not marked removable is never removed.
- Seen failing first: 14 of the 15 new manager tests failed before the code (missing folders, nothing copied). The name test passes either way. The race tests were written after the code, and the edit test failed with both backup comparisons in `removeFile` switched off, then passed with them restored.
- Neighbours run green: `agents/accounts/` (all files), `http/shared-config-routes.test.ts`, `http/accounts-routes.test.ts`, `http/profile-settings-routes.test.ts`, `agents/claude-code.test.ts`, `agents/claude-retention.test.ts`. 10 files, 152 tests, with the new ones.
- `pnpm typecheck` and `pnpm lint` exit 0.

### P6 (2026-12-05, Linux clone in WSL Ubuntu 24.04, Node 22)

- `packages/daemon/test/agents/accounts/shared-config.test.ts`, new `skill links` block (17 tests) with the real Claude adapter. Turning shared config on creates an empty shared `skills/`. Each shared skill is linked into every account as `skills/<name>`, a symlink whose target is the absolute shared skill folder, readable through the link, recorded under `links` in the ledger, while the account's `skills/` stays a real directory. A new shared skill is `missing` on inspect with nothing written, then `in_sync` and changed. `skills/synced/` and `skills/.trash/` in the account are never listed or touched, and shared folders named `synced` or hidden are not linked. A same-named real directory in the account is a `conflict`, kept with its files and never recorded. The account's own skill is `extra` and a file in `skills/` is ignored, as is a file in the shared `skills/`. When the owner moves a shared skill out of the shared folder, inspect reports `extra`, then the apply removes only that link, keeps the other skill's link, drops the ledger entry and leaves the moved skill's files intact. A link the account pointed elsewhere and a dangling link Puddle never made stay as `extra`, and the outside folder keeps its files. A foreign link with a shared skill's name is a `conflict` and keeps its target. A link to the shared skill found in place is accepted without being recreated or recorded, and stays when the shared skill goes. A recorded link to an old Puddle home is moved to the current shared folder and the old folder keeps its files. A link inside the shared `skills/` folder is a `conflict` and is not linked. A symlinked `skills/` folder on either side is one `conflict` item named `skills/` and nothing is written through it. Inspect never creates the account's `skills/`. Deleting an account with `removeDirWithin` leaves the shared skill and its files, and the other account's link still reads them. Adopt and reset answer null for a skill.
- `packages/daemon/test/agents/accounts/shared-links.test.ts` (8 tests, new), with a race injected just before the next rename or symlink: a directory with a file that takes the link's name during removal is moved back with its file, reported `extra` and its ledger entry kept. A link someone else removed first counts as gone. An untouched link is removed and its entry dropped. A directory that appears just before the link is created is kept as a `conflict` and nothing is recorded. A corrupt ledger, or one whose `links` are not strings, aborts before the account's `skills/` is created. Recording a link keeps the ledger's `files` and `written`. A recorded name outside the folder (`skills/../escape`) is ignored and the link there is untouched.
- `packages/daemon/test/agents/accounts/link-dir.test.ts` (7 tests, new): on win32 the helper asks for a junction with an absolute target, elsewhere a `dir` symlink with the target resolved, through an injected `symlink`. A real link reads through and `readLinkTarget` returns its target. An existing entry is never replaced (EEXIST). `readLinkTarget` is null for a directory, a file and a missing entry. `sameLinkTarget` compares exactly on POSIX and ignores case and the `\\?\` prefix on win32.
- Seen failing first: 15 of the 17 manager tests failed with the adapter change reverted. The `synced`/`.trash` test and the adopt/reset test pass either way. `link-dir.test.ts` failed on the missing module. The race tests in `shared-links.test.ts` were written after the code. The directory race test failed with removal changed to a recursive delete without the target check, and passes with it restored.
- Neighbours run green: `agents/accounts/` (all files), `http/shared-config-routes.test.ts`, `http/accounts-routes.test.ts`, `http/profile-settings-routes.test.ts`, `agents/claude-code.test.ts`, `agents/claude-retention.test.ts`, `sessions/conversation-share.test.ts`. 13 files, 214 tests, with the new ones.
- `pnpm typecheck` and `pnpm lint` exit 0.

### P6 review fixes (2026-12-05, Linux clone in WSL Ubuntu 24.04, Node 22)

- `shared-links.test.ts` (16 tests, 8 new). The injected race now also fires before `link`. A file that took the link's name during removal goes back without replacing a second file that took the name just before it went back: the second file stays, the first is kept at its backup name and reported as a `conflict`. A backup that is still a link to a recorded target is unlinked and its ledger entry dropped. A backup directory is reported as a `conflict` with its files kept, and inspect leaves a backup in place. With the platform injected as darwin, a shared skill renamed only in case moves Puddle's link and its ledger key to the new spelling and reports one `in_sync` item, a shared `Synced` is not linked, and two shared skills whose names differ only in case are one `conflict` with nothing written. As linux, the two names stay apart.
- `shared-config.test.ts`: an apply on a shared folder without `agents/`, `output-styles/` and `skills/` creates them, and a symlinked shared `skills/` is still reported as a `conflict` rather than failing the apply.
- Seen failing first: the file race, the backup directory, the three darwin tests and the missing-folders test failed before the code. The backup-link test was first written with `existsSync`, which follows the dangling link, and passed before the code. It was corrected to read the folder, and was not run again against the old code. The symlinked-folder test is a guard and passes either way.
- Not verified: real case-insensitive NTFS or APFS, and a junction raced in on win32.
- Neighbours run green: `agents/accounts/` (all files), `http/shared-config-routes.test.ts`, `http/accounts-routes.test.ts`, `http/profile-settings-routes.test.ts`.

### P7 (2026-12-05, Linux clone in WSL Ubuntu 24.04, Node 22)

- `packages/daemon/test/agents/accounts/shared-settings.test.ts` (23 tests, new) with the real Claude adapter and the manager. Overlay keys reach every account, the account's other keys stay, and the ledger's `settings` field records each key's digest as written. A status line and hooks installed by Puddle's installers are deep-equal after the merge. `installClaudeTurnHooks` after an apply keeps the overlay keys and adds its `Stop` hook beside the status hooks, and the next apply reports both keys `in_sync` without writing. An owner edit of the overlay reaches an account whose value still matches the ledger. A value changed in one account stays (`local_change`) while the other account takes the new value. A value the account had before the overlay named its key is never replaced. An equal value written with another key order and no spacing is recorded as not written and the file's bytes are untouched. Reports carry no value (a marker in local and shared values never appears). Compare writes neither `settings.json` nor the ledger and reports `missing`. Dropping a key from the overlay removes it only from the account where Puddle wrote it, leaving an edited value and a value the account had first as `extra`. A key gone from both sides has its ledger entry dropped. An overlay with `hooks`, `statusLine`, `cleanupPeriodDays` (0 or 5000) or `__proto__` makes `checkProfile` throw `SharedConfigInvalid` naming the key, the apply reports one `conflict` for that key and the account's `settings.json` keeps its bytes, and `Object.prototype` is not polluted. An overlay that is not JSON is refused without quoting it. A symlinked overlay is a `conflict` and never read. A corrupt account `settings.json` is a `conflict` and kept while `CLAUDE.md` still copies. A symlinked account `settings.json` is a `conflict` and its target is untouched. An absent overlay passes the check. Two core tests with an injected rule: a value that breaks it is refused naming the key and nothing is written, and a key without a rule passes through.
- `packages/daemon/test/http/shared-config-routes.test.ts` (5 tests added): apply merges the overlay into two accounts and the reply holds keys and states but no value. An overlay with `hooks`, `statusLine` or `cleanupPeriodDays` answers 400 `invalid_shared_config` naming the key, and no account gets `settings.json`, `CLAUDE.md` or a ledger. An overlay that is not JSON answers 400 the same way.
- Seen failing first: the four 400 route tests failed with 200 before the route change. The manager file first failed on the missing module, not test by test. As a check that it has teeth, with the reserved keys and the `written` condition on removal switched off, the hooks, statusLine, cleanupPeriodDays and removal tests failed, then passed with them restored.
- Neighbours run green: `agents/accounts/` (all files), `http/shared-config-routes.test.ts`, `http/profile-settings-routes.test.ts`, `http/accounts-routes.test.ts`, `agents/claude-code.test.ts`, `agents/claude-hooks.test.ts`, `agents/claude-statusline.test.ts`, `agents/claude-retention.test.ts`, 15 files, 251 tests, with the new ones. Every adapter iteration: `test/agents/` and `test/sessions/terminal-agent-monitor.test.ts`, 45 files passed and 4 skipped, 483 tests passed and 9 skipped.
- `pnpm typecheck` and `pnpm lint` exit 0.

### P8 (2026-12-05, Linux clone in WSL Ubuntu 24.04, Node 22)

- `packages/daemon/test/sessions/pre-launch.test.ts` (14 tests, new). Ten use the daemon fixture with a fake independent launcher that records each dispatch, and a fake agent whose floor and shared config hooks record when they run. Create, resume and migrate each raise the floor (with the profile's value) and apply shared config to the launching account before the launch is dispatched, and migrate does it for the target account. With the setting off only the floor runs. A shared config apply that throws still launches and raises one warning notice naming the error for that session. A floor that throws refuses create with 409 `retention_unconfirmed` before any placement or launch, refuses resume and leaves the session `exited`, and refuses migrate with the session still on its source account and no `migrated` event. The apply is told the account is idle for the first session, busy for a second live session on the same account, idle for a session on another account, and busy when a runtime owner is bound to the account although its row says `exited`. An account outside the profiles tree is refused before the adapter is called. Three use the real Claude adapter and manager through `AccountPreLaunch` directly: the profile's floor and an edited shared `CLAUDE.md` reach a fresh account, a corrupt `settings.json` is refused and keeps its bytes, and a corrupt ledger is returned as an error without its content while the launch is not refused.
- `packages/daemon/test/sessions/migration/service.test.ts`, 2 new tests: the pre-launch step runs for the target before the source owner is stopped, and a refusal leaves the owner `running`, the account unchanged and nothing copied or resumed.
- `packages/daemon/test/sessions/pre-launch.test.ts`, 2 more tests: the create notice for a failed shared config apply is raised only once the session row exists, and a create that fails at the placement insert raises no notice and dispatches no launch.
- `packages/daemon/test/sessions/runtime/service.test.ts`, 1 new test: a runtime restart whose pre-launch step refuses leaves the owner bound, stops nothing, resumes nothing and records no `killed` event.
- Seen failing first: the ten fixture tests failed by assertion with the service not yet calling the step (the step ran nowhere, or create resolved instead of refusing). With only the migration call switched off, the two migrate tests here and the two in `migration/service.test.ts` failed, then passed with it restored. The three Claude adapter tests and the outside-tree test were written after the code and passed at once.
- Neighbours run green: `sessions/session-service.test.ts`, `sessions/creation/`, `sessions/migration/`, `sessions/runtime/`, `sessions/shared-sessions.test.ts`, `sessions/handoff.test.ts`, `sessions/terminal-agent-monitor.test.ts`, `agents/accounts/`, `http/shared-config-routes.test.ts`, `http/accounts-routes.test.ts`, `http/profile-settings-routes.test.ts`, 21 files, 338 tests. Then `test/agents/`, `integration/e2e.test.ts`, `sessions/native-creation.test.ts` and `sessions/terminal-sessions.test.ts`, 48 files passed and 4 skipped, 502 tests passed and 9 skipped.
- `pnpm typecheck` and `pnpm lint` exit 0.

### P8b (2026-12-05, Linux clone in WSL Ubuntu 24.04, Node 22)

- `packages/daemon/test/agents/claude-launch-settings.test.ts` (13 tests, new). The project key replaces every character that is not a letter or digit (`/private/tmp/x` gives `-private-tmp-x`, the name Claude 2.1.209 used) and gives no key past 200 characters. The store key of a real linked worktree, made with `git worktree add`, equals the key of the main root. A subdirectory maps to the main root, a symlinked path to the real path, and a plain directory outside any repository to its own real path. The launch file holds exactly `autoMemoryDirectory` (`shared/memory/<key>`) and `cleanupPeriodDays`, and the memory folder exists. The canonical store's `<key>/memory/` (a file and a nested file) is copied in, a symlink inside it is left out, and the store keeps its files. A second launch after Claude edited the shared copy and the store changed overwrites nothing and copies nothing new. For a repository the store has not adopted, the account's own real `projects/<key>/memory/` is the source. With shared config off an earlier file is removed, `launchSettingsArgs` returns nothing, and a fresh account gets no `puddle-launch/` folder. A symlinked `puddle-launch/` is refused and nothing is written through it. A session id like `../escape` is refused, and a floor of 0 is refused with no file written. A path too long for a key writes no file and throws naming memory. The `autoMemoryDirectory` rule accepts an absolute path only (not relative, empty, a number or one with a NUL).
- `packages/daemon/test/agents/claude-code.test.ts`, 2 new tests: launch and resume put `--settings <file>` after the session id or `--resume <ref>` and before the skip flag and the prompt, only once the file exists, and not without `configDir`. A headless turn's command carries `--settings <file>` after `--resume`.
- `packages/daemon/test/agents/accounts/shared-config.test.ts`, 4 new tests with the real Claude adapter and manager: `prepareLaunch` with the setting on writes the launch file and copies the store memory into the shared folder, and the account's launch arguments then carry the file. With the setting off an earlier file is removed and a new account gets no folder. An account outside the profiles tree is refused before anything is written. An agent without the hook gets nothing.
- `packages/daemon/test/agents/accounts/shared-settings.test.ts`, 1 new case: an overlay carrying `autoMemoryDirectory` is refused like the other reserved keys and writes nothing.
- `packages/daemon/test/sessions/pre-launch.test.ts`, 4 new tests. With the fake agent: create passes the repository, and resume and migrate pass the session's worktree, to the hook for the launching account. With the setting off the hook still runs with no shared folder. A hook that throws still launches and raises the one warning notice. With the real Claude adapter through `AccountPreLaunch`: the file appears with the shared memory folder and the profile's floor, and is removed again once the setting is off.
- `packages/daemon/test/runtime/execution/provider-status.test.ts`, 1 new test: a real `RuntimeAgent` for Claude, with a fake `claude` on the launch PATH that only prints its version, starts with `--session-id <id> --settings <file>` when the file exists for that session.
- Seen failing first: `claude-launch-settings.test.ts` and `shared-config.test.ts` failed to load on the missing module. The seven new tests in `claude-code.test.ts`, `pre-launch.test.ts` and `provider-status.test.ts` failed by assertion (no flag, no hook call, no notice, no file). All passed once the code was in. The `autoMemoryDirectory` overlay case was written together with the reserved key. As a check that it has teeth, with the key renamed in `shared-settings.ts` it failed, then passed with it restored.
- Neighbours run green: `test/agents/` (every adapter iteration), `sessions/terminal-agent-monitor.test.ts`, `sessions/migration/`, `sessions/runtime/`, `sessions/session-service.test.ts`, `sessions/session-refs.test.ts`, `sessions/shared-sessions.test.ts`, `sessions/pre-launch.test.ts`, `http/shared-config-routes.test.ts`, `http/accounts-routes.test.ts` and `runtime/execution/`: 68 files passed, 4 skipped and 1 failed, 694 tests passed, 9 skipped and 1 failed. The failure is `agents/claude-code/transcript-io.test.ts`, its same-size rewrite check on the usage cache (`claude-code/usage.ts`, not touched here). It failed in both batched runs and passed when run alone and with the rest of `test/agents/claude-code/`. The same batch at the base commit `e0ad7500`, without these changes, fails the same test the same way, so it predates P8b.
- `pnpm typecheck` and `pnpm lint` exit 0.

### P8b review (2026-12-05, same clone)

- `claude-launch-settings.test.ts` now has 24 tests. New: with 365 in the account's `settings.json` and a floor of 30 the launch file holds 365, project values of 400 and 500 give 500, lower values give the floor, a corrupt project file is passed over and a value too large to write safely leaves the key out. A corrupt or symlinked account `settings.json` fails the step and keeps the earlier file. A git failure other than "not a git repository" (git missing from `PATH`) rejects for a linked worktree and keeps the earlier file. A separate git dir repository gets its working tree's key. A bare repository and linked worktrees of a bare or separate-git-dir repository get a reason, and the notice names "bare repository" or "main working tree", never "too long". The key of a linked worktree equals the store directory the real `ConversationShare` adopts from a conversation written under the name Claude 2.1.209 gave (spelt out character by character in the test), and the launch finds that directory's memory. Collection removes old files of sessions `keep` rejects and old temporary files, spares fresh files, kept sessions and other names, and refuses a symlinked folder.
- `accounts/observations.test.ts`, 2 new tests: startup collects after the shared config apply and before the login check, keeping running and stopped rows of the account and rejecting archived, migrated and missing ones. A failed collection is logged and the login check still runs.
- `accounts/shared-config.test.ts`, 1 new test and 1 extended: the manager collects with the setting off, refuses an account outside the profiles tree, and returns 0 for an agent without the hook.
- Seen failing first: each new test failed by assertion or on the missing function before its code (the retention test got 30 for 365, the git test resolved to the worktree's own key, the reason tests got `null`). The adopted-store test was written after the key code and passed at once.
- Neighbours green: `test/agents/` with `sessions/terminal-agent-monitor.test.ts` (46 files passed, 4 skipped, 1 failed), and `sessions/pre-launch`, `shared-sessions`, `conversation-share`, `session-service`, `sessions/migration/`, `http/shared-config-routes` and `http/accounts-routes` (8 files, 154 tests). The one failure is again `agents/claude-code/transcript-io.test.ts`, which fails alone in this clone at `69c35909` too, before P8b.
- `pnpm typecheck` and `pnpm lint` exit 0.

### P9a (2026-12-05, Linux clone in WSL Ubuntu 24.04, Node 22)

- `packages/daemon/test/agents/claude-limit.test.ts` (13 tests, new). The Claude patterns recognise `Usage limit reached` with the wrapping-up, reset and automatic-continuation suffixes, `You've hit your session limit`, `weekly limit`, `Opus limit` and `Sonnet limit` (straight or curly apostrophe) and `You're out of extra usage`, on the screen and as a turn failure. They do not match the monthly spend limit, the context limit, the subagent spawn limit or prose that mentions a weekly limit. `limitFailure` matches the `StopFailure` value `rate_limit` and a 429 `rate_limit_error` message, and none of `overloaded`, `authentication_failed`, `server_error`, `max_output_tokens`, `unknown`, `Claude turn failed` or `Cancelled`.
- `packages/daemon/test/pty/pty.test.ts`, 2 new tests: after `rearmLimit` the text still in the tail does not fire again, new text split across two chunks does, and the latch holds until the next rearm. Rearming stays correct after the old text has scrolled out of the 2000-character tail. The existing once-only test still passes, so the legacy owner keeps its behaviour.
- `packages/daemon/test/runtime/state/limit.test.ts` (3 tests, new): one condition per owner with segment, source and time, the same evidence is not a new condition, stronger evidence replaces it with a new id, weaker evidence never downgrades it, a limit in another segment gets its own id, clear notifies once, and callers get copies.
- `packages/daemon/test/runtime/execution/limit.test.ts` (5 tests, new). A real `RuntimeAgent` for Claude with full native sync, its hooks posting to the owner's signal endpoint, and a fake `claude` that only prints its version on the launch PATH. Limit text in the PTY sets a `screen` condition, the same text left in the tail does not fire twice, a turn start clears it, and a second limit fires again. A `turn_failed` with `rate_limit` or a limit text sets `hook`, one with `Cancelled` or `overloaded` does not, and a later screen match does not downgrade it. A screen condition raised mid-turn is upgraded to `hook` when that turn fails with `rate_limit`. A failed turn for another conversation is ignored, a native switch clears the condition, and a natural exit keeps it.
- Seen failing first: the two new files under `runtime/` failed to load on the missing `runtime/state/limit.js`, the pattern tests failed by assertion (no `limitFailure`, no match for `You've hit your …`), and the two detector tests failed on the missing `rearmLimit`. All passed once the code was in: 4 files, 51 tests.
- Neighbours: `runtime/execution/`, `runtime/host.test.ts`, `runtime/state/`, `sessions/terminal-agent-monitor.test.ts` and `pty/`: 48 files passed and 1 failed, 338 tests passed, 8 skipped and 1 failed. The failure was `runtime/execution/agent.test.ts`, its headless case, with `Unsafe host memory ledger file link count: managed-memory.sqlite-journal (0)` while acquiring a controller. That file passed all 6 tests when run again alone. It touches the host memory ledger, not limits, so it is recorded as a timing flake. A final run of the four new files with `runtime/execution/`, `runtime/state/`, `runtime/host.test.ts` and `sessions/terminal-agent-monitor.test.ts` passed: 29 files, 194 tests. `test/agents/` (every adapter iteration, `transcript-io.test.ts` included): 47 files passed and 4 skipped, 505 tests passed and 9 skipped.
- `pnpm typecheck` and `pnpm lint` exit 0.
- After review: `runtime/execution/limit.test.ts` gained a case where the limited turn keeps working. A turn start, the limit text, a mid-turn `working` status, a repaint of the banner and a repeated start of the same turn leave one `screen` condition, and the `rate_limit` failure upgrades it to `hook`: the observer sees only `screen` then `hook`. It failed first, the status signal cleared the condition.
- After review: `pty/pty.test.ts` gained a case where a limit phrase is split across a rearm that comes before anything fired. It now matches. It failed first, because every rearm moved the floor past the first half of the phrase. A rearm now changes nothing until the limit has fired.
- After review: `runtime/execution/limit-owner.test.ts` (4 tests, new) runs the provider-owner fixture as a separate owner process. The fixture writes `host.limitCondition()` to a private file after every change, and the runtime test adapter gained a fixed `limitReached` token the shell prints. Limit text gives a `screen` condition tagged with the current segment (the first segment, and a later one after a native switch and a fresh binding). A further native switch, killing the agent terminal and a `stop` each clear it. Typing `exit` in the agent shell keeps it after the owner exits. These tests passed at once, since they cover code that already worked. Mutating the host showed they catch regressions: tagging a fixed segment failed the first test, and dropping the clears on stop and kill failed those two.
- After review, neighbours: `runtime/execution/`, `runtime/state/`, `runtime/host.test.ts`, `pty/` and `sessions/terminal-agent-monitor.test.ts` passed (50 files, 345 tests, 8 skipped). `test/agents/`: 46 files passed, 4 skipped and 1 failed, the baseline `claude-code/transcript-io.test.ts`. `runtime/controller/`, `runtime/lifecycle/`, `runtime/daemon-adoption.test.ts` and `huddle/triggers/completions/execution.test.ts` had one failure per batched run, a different file each time (`agent-launch.test.ts` timing out, `terminal-launch.test.ts` on `runtime_memory_unavailable`). The same batch without these changes also failed `agent-launch.test.ts`, and both files pass alone with them, so these are recorded as contention flakes. `pnpm typecheck` and `pnpm lint` exit 0.

### P9b (2026-12-05, Linux clone in WSL Ubuntu 24.04, Node 22)

- `packages/shared/test/runtime.test.ts`, 1 new test: `runtimeLimitSchema` bounds the id, segment and time, and a source it does not know reads as `screen`. A runtime state from an older owner, with no `limit` and no `limit_events`, parses to exactly the same object. A newer state keeps both, `limit: null` stays null, `limit_events: 2` is refused, and `limit-state` events parse, including with a null limit.
- `packages/daemon/test/runtime/execution/limit-owner.test.ts`, 1 new test with the provider-owner fixture in its own process: the agent state carries `limit_events: 1`, the state's `limit` is null, limit text gives one `limit-state` event whose condition equals the inspected `limit`, and killing the agent terminal gives a second event with null and a null `limit`.
- `packages/daemon/test/runtime/controller/reconcile.test.ts`, 5 new tests. Four drive the real reconciler with a scripted owner client. A reported limit becomes one `runtime_limits` row with its session, segment, source and time. Observing it again adds nothing. A null limit sets `cleared_at`. A later screen limit and then a hook limit give two more rows with only the newest open. A stale observation of a cleared condition never reopens it. A limit naming another segment leaves the owner unsettled and writes nothing. An older owner without the field settles, its status is observed and no row appears. Forty successive limits keep the open one and 16 cleared rows. The fifth attaches the reconciler to the provider-owner fixture in its own process: limit text printed in the agent shell reaches `runtime_limits` for the session's placement and active segment, and a native conversation switch moves the runtime to a new placement and clears that row.
- Seen failing first: the schema test on the missing `runtimeLimitSchema`, the owner test on the missing `limit_events` (undefined), and the reconcile tests on the missing `limits` store (the segment test because the owner settled). All passed once the code was in.
- Neighbours: `runtime/controller/`, `db/` and `sessions/terminal-agent-monitor.test.ts` (27 files, 189 tests). `runtime/execution/`, `runtime/state/` and `test/agents/` (73 files passed and 4 skipped, 621 tests passed and 9 skipped, `transcript-io.test.ts` included and passing in this run). `runtime/host.test.ts`, `runtime/daemon-adoption.test.ts`, `runtime/daemon-ownership.test.ts`, `runtime/transport/`, `runtime/lifecycle/release.test.ts`, `host/startup/daemon.test.ts`, `host/removal/controller.test.ts`, `host/installation/collection/runtimes.test.ts`, `updates/checkpoints/` and `huddle/triggers/completions/reader.test.ts` (15 files passed and 1 skipped, 127 tests passed and 1 skipped). The whole `@puddle/shared` project (42 files, 225 tests).
- `pnpm typecheck` and `pnpm lint` exit 0.

### P10 (2026-12-05, Linux clone in WSL Ubuntu 24.04, Node 22)

- `packages/shared/test/api.test.ts`, 1 new test and the version assertion moved to 28.41: `limit_reached_at` may be absent, null or an ISO timestamp, and `yesterday`, 0 and `true` are refused.
- `packages/daemon/test/runtime/controller/session-limit.test.ts` (7 tests, new), on the real runtime database fixture. An open limit of the selected owner appears as `limit_reached_at` on `get` and `list` alike, for a `prepared`, `running` and `exited` binding, and goes when the row is cleared. It never appears for an `interrupted` or `failed` binding, after a stop request, when the placement selects no owner, when the binding moved to another segment (and comes back when it returns), after the session's account changes, or on an archived session.
- `packages/daemon/test/sessions/notification-limit.test.ts` (2 tests, new): a session with `limit_reached_at` gets the limit body naming "Continue on…" in place of the conversation preview, and the result passes `notificationContentSchema`. Without the field, or with null, the preview stays.
- `packages/web/test/dev/session-limit.mjs` with `session-limit-fixture.tsx` and `.html` (new, added to `test:preview`), run against `vite --mode ui-preview` from the Linux clone with no daemon. Two agent sessions of one account, one at its limit. Only that row has the badge. In light and dark it uses the `--warning` token, has at least 3:1 contrast against the colour behind it and is visible. Hovering it shows the tooltip. The limited row's menu lists "Continue on…" and not "Move to account…", the other row the reverse. No page errors. Screenshots of both themes were looked at. Playwright in the clone's lockfile wants headless shell build 1243, which is not installed, so the run pointed `chromium.launch` at the installed build 1234 through a preloaded `executablePath` override instead of downloading.
- Seen failing first: the shared test on the old version and the missing field (null read back as undefined), the store tests on the missing `limit_reached_at`, the notification test on the missing body, and the browser script on the missing badge (run with the old `SessionRow.tsx` and `SessionActions.tsx` copied into the clone). All passed once the code was in.
- Neighbours: `runtime/controller/`, `db/` and `sessions/` (53 files, 424 tests). Web `test/workspace`, `test/shell`, `test/status` and `test/dev` (24 files, 203 tests). The existing `test/workspace/sessions/lifecycle.browser.mjs` passes with the same Playwright override.
- `pnpm typecheck` and `pnpm lint` exit 0.

### P10 review fixes (2026-12-05, Linux clone in WSL Ubuntu 24.04, Node 22)

- `packages/daemon/test/sessions/notification-limit.test.ts` (4 tests, 2 new). With no other account of the agent in the profile (the only account, another agent's account, a Claude account in another profile, or a missing account) the body is "Usage limit reached." and names no action. The same holds for a session with a missing worktree or an archived one, which the menu also leaves without the action.
- `packages/daemon/test/runtime/controller/notification-limit.test.ts` (4 tests, new), on the real runtime database fixture. An attention row and a limit row written in one transaction, then delivered by `RuntimeNotifications`, which reads the session back from the store. With a content reader that throws, the fallback sends the limit body. With the real `notificationContent` it sends the same. Each case runs with and without a second account of the agent.
- `packages/web/test/dev/session-limit.mjs` gains a third session at its limit on the only account of another agent. Its tooltip reads only "Usage limit reached" and its menu lists neither "Continue on…" nor "Move to account…". Run three times in a row against the UI-only preview with the same Playwright override as above.
- Seen failing first: the single-account and menu-rule notification tests and the two single-account delivery tests (they got the "Continue on…" body), and the browser script with the committed `SessionRow.tsx` copied into the clone (the full tooltip). The delivery tests with a second account passed before the fix: they close a coverage gap and found no fault.
- Neighbours: `runtime/controller/notification-delivery.test.ts`, `runtime/controller/notifications.test.ts`, `runtime/controller/session-limit.test.ts`, `agents/agent-notifications.test.ts` and `network/push-notifications.test.ts`.
- `pnpm typecheck` and `pnpm lint` exit 0.

### Browser check of Settings → Sessions (2026-12-05, UI-only preview)

- Run with `vite --mode ui-preview` from the Linux clone, sample data and no daemon, in a 1280 by 800 window, dark and light.
- "Keep agent transcripts for at least" shows 3650. Typing 0 commits 1 through the shared number field.
- "Share agent config between accounts" is off, turns on, and its description changes. Both rows sit and read like their neighbours in both themes. The console stayed free of errors.
- At 375 pixels wide the desktop Settings dialogue is cramped for every row, old and new.
- Not covered: a real host, so the switch never ran an apply, and the "Shared agent config not applied" notice was not raised.

### Batch run after P7, P8 and P8b (2026-12-05, same clone)

- `pnpm typecheck`, `pnpm lint` and `pnpm build` exit 0.
- All six shards: 609 test files passed, 7 failed and 12 skipped. 5417 tests passed, 10 failed and 38 skipped.
- Six failing files are in the recorded baseline for this clone: `legacy-transition`, `executable`, `retention`, `agent-launch`, `transcript-io` and `adoption` (database is locked).
- The seventh, `huddle/operations/spawns/feedback.test.ts`, failed once under load and passed 5 of 5 runs alone. It is a timing flake.
- `pnpm test:e2e`: 8 files passed and 1 skipped, 26 tests passed and 1 skipped.

### Browser check of the limit badge (2026-12-05, UI-only preview)

- Run with `vite --mode ui-preview` from the Linux clone on the fixture page `test/dev/session-limit-fixture.html`, in a 1280 by 800 window, dark and light.
- A session at its limit shows the gauge badge in the warning colour at the right of its row. A session within its limit shows none. The badge has no border or backing and reads clearly in both themes.
- The session menu of the limited Claude session reads "Continue on…". The console stayed free of errors.
- Hovering a row swaps the badge for the ellipsis, as with the other row badges.
- Not covered: the tooltip appearing on a real pointer hover (the check read its accessible name instead), the real workspace sidebar, the collapsed rail and the mobile rail.

### Batch run after P9a, P9b and P10 (2026-12-05, same clone)

- `pnpm typecheck`, `pnpm lint` and `pnpm build` exit 0.
- All six shards: 718 test files passed, 3 failed and 16 skipped. 5475 tests passed, 5 failed and 33 skipped.
- The failing files are in the recorded baseline or its database-locked class: `legacy-transition`, `executable`, `spawns/retention` and `huddle/controller/removal`.
- `pnpm test:e2e`: 8 files passed and 1 skipped, 26 tests passed and 1 skipped.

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

### P10

- A real usage limit. The badge and the notification text were checked against stored rows and fixtures only, not a session whose owner saw a limit and sent its attention notification through a running daemon.
- The notification rides on the attention notification. A limit while the session keeps running and never waits for input raises no alert until it does. Whether Claude's limited turn ends in `waiting_input` is unconfirmed on the binary.
- The real sidebar inside the workspace and the mobile session rail. The fixture renders `SessionRow` on its own. The collapsed rail, the tab strip and the mobile rail show no badge, by design for now.
- The hover ellipsis floats over the row's right edge and covers the badge while the row is hovered, as it covers the other row badges. On touch screens the ellipsis is always shown, so the badge is hidden there too. The fixture test hovers the badge directly.
- The tooltip on keyboard focus. The badge is an icon, like the other row badges, and is not focusable.
- An older client against this daemon and the reverse. The schema test covers stripping and absence, but no older build was run.

### P9b

- An older daemon talking to a new owner. The schema strips the unknown field and the event type is ignored by `parseRuntimeMessage`, which the existing future-event test covers, but no daemon built from an older release was run against this owner.
- A new daemon adopting a live owner from an older release over a real upgrade. The scripted owner stands in for it.
- A lost owner leaves its row open, even after a deliberate stop. That is deliberate, but P10 and P14b must check the runtime binding before acting on a row, not only `cleared_at`. Retirement is now covered (added after review): `reconcile.test.ts` retires a real owner holding a screen limit after a stop (row cleared), a natural exit (row open) and a SIGKILL after stop intent (binding interrupted, row open). The control stream is closed first, so only the retirement path settles the row. An owner that exits after a stop with `persistence_pending` or a journal cursor mismatch takes the same interrupted path as the SIGKILL case. That exact state was not produced in a test.
- Anything on the binary, for the same reasons as P9a.

### P9a

- The host's own clear on a segment change. `RuntimeAgent` clears the condition first whenever its conversation changes, so an owner test cannot tell the two apart.
- Anything on the binary. The patterns come from strings inside the 2.1.303 binary, read without running it. No real limit screen, `StopFailure` payload or Claude auto-continue countdown was seen (facts 1 to 3).
- Codex: its `limitReached` pattern now drives the screen condition in the runtime owner, but Codex has no `limitFailure`, and no Codex limit screen was checked.
- An agent without hook signals (fallback native sync) keeps a screen condition until it switches conversation or stops, because plain output never clears it. Not exercised with a fallback owner.
- A `StopFailure` for a turn whose start the control never saw (for example right after an owner restart) is not classified. Not tested on purpose: it fails closed.

### P8b

- A submodule was not tested directly. It takes the same path as the separate git dir case (its git dir is the common one), which is tested. The store name Claude gives a submodule or a separate-git-dir repository was not checked.
- That project `.claude/settings.json` and `settings.local.json` are read from the launch directory. Create passes the repository, so a worktree's own untracked `settings.local.json` is not read there. Claude's exact project settings lookup was not checked on the binary.
- Anything on the binary. Nothing was run on a real `claude`, signed in or not. Open: that `--settings <file>` merges with the account's `settings.json` so Puddle's hooks and status line stay in effect (fact 5), that `autoMemoryDirectory` from it is honoured and that Claude writes memory there on both accounts (fact 6), and that a refused key in the per-launch file drops only that file.
- The store key rule on the installed version (fact 7). The code relies on the 2.1.209 finding that a worktree's store is named after the main root, and on the docs for memory being per repository. The escaping is pinned only against the one name 2.1.209 produced. A repository whose escaped root passes 200 characters gets no file, because Claude's hash for those names was not reproduced, and that limit was not checked on the binary either.
- Whether Claude writes memory into the folder before it exists or needs it created. Puddle creates it at the first launch, so this does not matter for Puddle launches.
- Memory written into the store after the first launch of a repository (for example by a TUI started outside Puddle, or by an owner from an older runtime release) is not copied again. It stays in the store and Puddle launches no longer read it.
- A launch from an older runtime release ignores the file, as designed. Not tested against a pinned older owner.
- Custom session directories. Create passes the repository, so a session whose directory is outside its project's repository would get the repository's memory. No such case was found in the code, and none is tested.
- Windows: the rename of the staging folder and the launch file over the same path, and path escaping with a drive letter and backslashes (the rule replaces both with `-`, matching the documented rule, not checked on Windows).

### P8

- A real runtime owner. The tests dispatch to a fake launcher, so the order against the owner's own turn hook writer (`installClaudeTurnHooks`, which runs after dispatch) is reasoned from the code, not run. Another session's owner launching on the same account during this apply can still drop a key the daemon just merged, as the design says.
- A real `claude` reading the files the step wrote. Nothing was run on the binary.
- The legacy in-process backend runs the same step, since it sits before the backend choice, but no test drives it through that backend.
- Queued MCP changes. Nothing is queued yet, because MCP sync is P16. Only the `accountIdle` flag the queue will need is tested, with a fake adapter.
- The idle check reads session rows and runtime bindings at the moment of the step. A session that starts on the same account between the step and the dispatch is not seen. Create is not serialised with resume and migrate, so this gap is real.
- The notice in a browser. It uses the existing `notice` event, which the client shows as a toast, and that was not checked in the preview.
- Windows, as for P1: the floor's atomic rename over a `settings.json` a live Claude holds open.

### P7

- A real Claude Code loading the merged keys from `settings.json` under `CLAUDE_CONFIG_DIR`. Only `cleanupPeriodDays` has a value rule, checked on 2.1.303. Every other key passes through unvalidated, so an overlay value Claude refuses would switch off the whole file, Puddle's hooks included, in every account. Nothing was run on the binary for this package.
- The apply report cannot say a key was not validated, as the design wanted, because the item schema is strict and P7 has no wire change. SPEC lists the one key Puddle validates instead.
- A live Claude or runtime owner rewriting `settings.json` during the merge. The merge goes through `updateJsonFile`, whose retry on a changed file was tested in P1, but no race was injected into the overlay merge itself.
- A ledger write that fails after `settings.json` was written. The next apply then finds the values equal and records them as not written, so dropping those keys from the overlay later leaves them in the account as `extra`. Reasoned, not tested.
- Windows: the overlay read uses `O_NOFOLLOW`, which does not exist there (the `lstat` check stands in), and a rename over a `settings.json` a live Claude holds open, as in P1.
- No UI. The items appear in the parity panel (P15b), and there is no Settings control for the overlay. The owner edits the file by hand and presses Apply, which needs P15b or a direct request until then.

### P6

- A real Claude Code finding a skill through a `skills/<name>` link under `CLAUDE_CONFIG_DIR`. That comes from the documentation check only (fact 8 is still open) and needs a session.
- Windows. Creating a junction, reading its target back (`readlinkSync` may return a `\\?\` path, which `sameLinkTarget` is meant to absorb), removing it with `unlinkSync`, renaming it to a backup name, and whether `lstat` reports it as a symbolic link were not run. Neither was a recursive `rmSync` of an account folder holding a junction: on Linux it unlinks the link without following it, which the test pins, but on Windows that was not checked. The win32 branch is tested only through the injected platform.
- Claude's own `skills/synced/` sync and `.trash` moves while Puddle links skills. The tests use hand-made folders and need a signed-in account.
- A real process replacing a link with a directory while Puddle removes it. The move-back is tested with a change injected before the rename, not with a real process. A change landing between the check of the renamed entry and its `unlink` would remove whatever link then sits at the private name, never a directory or file, since `unlink` refuses a directory and the name is Puddle's own.
- A case-insensitive file system with `Review` shared and `review` in the account. They would be listed as two names for one folder, so the account's folder would be reported as `extra` and the link as a `conflict`.
- A shared folder on a network path, which Claude does not follow according to the docs. Puddle keeps the shared folder under the Puddle home, which is expected to be local.
- No UI. The items appear in the parity panel (P15b).

### P5

- A real Claude Code loading the copied `agents/*.md` and `output-styles/*.md` under `CLAUDE_CONFIG_DIR` (`/agents`, `/output-style`). That comes from the documentation check only and needs a session.
- Whether Claude reads agents from subfolders of `agents/`. Puddle shares only files directly inside each folder.
- Claude or the owner editing an account copy while Puddle removes it. The move-back is tested with a write injected at the first rename, not with a real process. A write landing between the second hash and the delete is still lost, as with the replacement's backup.
- A case-insensitive file system (macOS default, Windows) with `Reviewer.md` in the shared folder and `reviewer.md` in the account. They would be listed as two items for one file.
- Windows, as for P4a: rename and hard link of a file another process holds open, and the missing `O_NOFOLLOW`.
- No UI. The items appear in the parity panel (P15b).

### P4b

- No UI calls the routes yet. The parity panel (P15b) is where "Use shared" and "Make this the shared version" appear, so nothing was checked in a browser.
- The routes were tested through Hono in process, not through a running daemon or the CLI gateway. That they stay off the remote allowlist follows from `connector/src/policy.ts` denying anything it does not list, and was not run through a connector.
- A live Claude editing the account's `CLAUDE.md` during a reset, or the owner's editor saving the shared file during an adopt. The refusal is tested with a write injected at the first rename or link, not with a real process.
- Adopt replaces the shared file by rename, so an editor holding the shared file open keeps its old inode. Whether a given editor then saves over the new version was not checked.
- Windows, as for P4a: rename and hard link of a file another process holds open, and the missing `O_NOFOLLOW`.
- An apply only covered `CLAUDE.md` until P5, P6 and P7 add their categories. Adopt and reset answer 404 for a category until its package lands (P5 added `agents` and `output_styles`).

### P4a

- A real Claude Code reading the copied `<config_dir>/CLAUDE.md` as its user memory under `CLAUDE_CONFIG_DIR`. That comes from the documentation check, not a run on the binary, and needs a session.
- Claude editing the account's `CLAUDE.md` while Puddle copies it. The write rechecks the target right before the rename and drops the copy when it changed, but the check and the rename are not one atomic step.
- The Settings → Sessions toggle has no web test of its own, only one for its sync entry. It was checked by hand in the preview (see the browser check above), without a host behind it.
- Windows. The copy renames over the account file and opens with `O_NOFOLLOW`, which does not exist there (the `lstat` check stands in). A rename over a `CLAUDE.md` that a live Claude holds open can fail with EPERM or EBUSY. Left to the `integration` branch.
- The pre-launch apply was P8 and is now built: an owner edit of the shared file also reaches an account before each launch on it.

### P1

- Windows. The win32 branch of `isPathWithin` is tested only as a pure function. Real junctions, `realpathSync` on `\\?\` paths and a rename over a file another process holds open (EPERM or EBUSY, which the design leaves to the `integration` branch) were not run.
- The race between the daemon and a runtime owner writing `settings.json` at the same moment. The retry is tested with a writer that lands inside the mutation. The owner process itself still runs the release it was launched from, so live owners from older releases keep the plain writer.
- The three existing writers take only a directory, not `PuddlePaths`, so they do not call `assertPuddleOwnedConfigDir`. Their directories come from the account row as before. New writers in later packages call the guard first.
- A `settings.json` symlink that the repair refuses (a link to a directory, a file over 1 MiB or a `.credentials.json`) keeps the installers throwing. Interactive launches on that account then run with `native_sync: fallback`, so the turn and `StopFailure` hooks are missing. This was reasoned from `runtime/execution/agent.ts`, not run end to end.
- The import repair was tested on the adapter directly, not through `POST /api/accounts`: the route tests use the fake adapter.

### P2

- Claude actually keeping transcripts for the written `cleanupPeriodDays`. No sweep was run. The accepted range comes from the native Windows build (fact 15 is still open for the Linux build).
- The pre-launch check that refuses a launch when the floor cannot be confirmed was P8 and is now built. A `claude` started outside Puddle still runs with whatever value the account holds.
- A `claude` started outside Puddle against an account folder, and headless or interactive launches, rely on the value on disk only. P8b adds the per-launch copy, but only while shared config is on.
- There is no web test for the Settings → Sessions row itself, only for its sync entry. It was checked by hand in the preview (see the browser check above).
- Lowering the setting never lowers an account's value, by design. There is no way in Puddle to shorten retention again. An owner who wants that edits the account's `settings.json` by hand.
- The owned-directory check on win32 and the owner process's plain turn-hook writer racing the floor, as in P1.

### P3

- A real Claude Code writing `memory/` or subagent transcripts under two accounts before adoption. The tests use hand-made directories with the fake adapter.
- How Claude itself treats a transcript copy kept as `<ref>.jsonl.<label>.conflict` after a same-ref conflict. Puddle's catalogue and recovery skip it. Whether `claude --resume` of a non-UUID name fails or matches a session name was not checked on the binary.
- A real agent writing into its dir during a merge. The swap (move aside, link, then merge) is tested only through a merge made to fail with file modes.
- Windows. Renaming a file that a live Claude holds open can fail with EPERM or EBUSY there. The swap means such a failure leaves the account linked and the rest in staging for reconcile, but until then the remaining files sit outside the store. A merge on Windows should run with the agent stopped, or the rename should be retried a bounded number of times on EPERM and EBUSY. Neither is built, since Windows support lands on the `integration` branch.
- Windows. The merge uses `rename`, `rmdir` and `lstat` only, but junctions and case-insensitive name collisions were not run.
- A merge across file systems. The canonical store and the account folders both sit under the Puddle home, so `rename` is expected to stay on one device. That was not tested on a split layout.
