# Peer agents: acceptance

Status: the design is in [`docs/roadmap/peer-agents.md`](../roadmap/peer-agents.md). Written on 2026-12-21. Built so far: this record (X0), the per-adapter effort check (X2), the per-agent launch option capability (X3), the provenance store (X8), the pinned peer helper (X9), the owner prompt answer that keeps the automated turn (X29) and the settle event for exact asks (X30). On 2026-12-21 the owner answered open question 13 and the depth part of question 2 with "No limits" (roadmap D25): every limit that caps usage or parallel work is an optional setting that starts unset. He has answered none of the other open questions in section 13, so the build takes each default until he does. A second review on 2026-12-21 changed the plan, as listed under "Review notes" in the roadmap: X5 has a new goal, X11 and X13 were split, and X26 to X33, XM steps and XF17 and XF18 were added.

This document records what actually ships and how it was verified. Each work package updates its row, the automated coverage and the "Not tested" list in the same commit as its behaviour. Package names and dependencies follow section 10 of the roadmap.

## Status

| Package | Status | Waits for |
| --- | --- | --- |
| X0 Design and acceptance docs | done (2026-12-21), this document | nothing |
| X1 Fact spike on the installed CLIs | Started (2026-12-21): first Codex facts on Windows, see "Fact results so far" | X0, and the owner signing in |
| X2 Per-adapter effort check | done (2026-12-21), see "X2, 2026-12-21" | X0 |
| X3 Per-agent launch option capability | done (2026-12-21), see "X3, 2026-12-21" | X0 |
| X4 Codex model and effort | Not built | X1 (XF1 to XF4), X2, X3 |
| X5 Private migration options for a model move | Not built | X2, X3 |
| X6 Puddlang and huddle spawns take model and effort | Not built | X2, X3 |
| X7 Owner settings | Not built | X0 |
| X8 Provenance store | done (2026-12-21), see "X8, 2026-12-21" | X0 |
| X9 The pinned peer helper | done (2026-12-21), see "X9, 2026-12-21" | X0 |
| X10 Peer grant store and route file | Not built | X7, X8, X9 |
| X11 Route guard and read verbs | Not built | X10 |
| X12 Start | Not built | X2, X3, X8, X11 |
| X13 Asks, waits and acknowledgement | Not built | X12, X30 |
| X14 Set, steer, stop, lifetimes and the off switch | Not built | X13 |
| X15 Relay, consult and report | Not built | X14 |
| X16 Move | Not built | X5, X12, X13, X14 |
| X17 Owner takeover, hand back and quiet notifications | Not built | X13, X29 |
| X18 Generalised skill installer and the Claude skill | Not built | X9, X11, X27 |
| X19 Codex as a caller | Not built | X1 (XF5 to XF7), X4, X11 |
| X20 OpenCode as target and caller | Not built | X1 (XF13), X18 |
| X21 Gemini CLI and Antigravity | Not built | X11, X18, and the owner's answer to open question 4 |
| X22 Web | Not built | X7, X12 to X17 |
| X23 Idle cost on Windows and Linux | Not built | X13, X18, X30 |
| X24 Ceiling, documentation and gate pass | Not built | X22, X23 |
| X25 Optional MCP wrapper for Codex | Not built | X19, XF5 and XF16, and the owner's answer to open question 11 |
| X26 Restart observation and disposal | Not built | X13 |
| X27 The live guide | Not built | X11 |
| X28 Children excluded from automatic continue | Not built | X8 |
| X29 An owner prompt answer keeps the automated turn | done (2026-12-21), see "X29, 2026-12-21" | X0 |
| X30 Settle event for exact asks | done (2026-12-21), see "X30, 2026-12-21" | X0 |
| X31 The owner adopts an existing chat into a caller's tree | Not built | X17, and the owner's answer to open question 7 |
| X32 Move a child | Not built | X16 |
| X33 Bind peer requests to the runtime's own processes | Not built | X10, X11, XF18, and the owner's answer to open question 12 |

## Manual acceptance script

The steps are those of section 11 of the roadmap, with its own ids.

| Step | What it checks | Status |
| --- | --- | --- |
| XM0 | Idle cost on Windows and Linux | Not run |
| XM1 | The skill and the list | Not run |
| XM2 | Codex on Astra with high effort | Not run |
| XM3 | Ask and read | Not run |
| XM4 | The other direction | Not run |
| XM5 | Review with read access requested | Not run |
| XM6 | Relay | Not run |
| XM7 | Move as a hand over and as a continue | Not run |
| XM8 | A child waits on the owner, and the owner's answer is not a takeover | Not run |
| XM9 | Take over | Not run |
| XM10 | Limit, and moving a limited child | Not run |
| XM11 | Daemon restart mid-ask | Not run |
| XM12 | Stop the tree | Not run |
| XM13 | Kill switch | Not run |
| XM14 | Loops and addressing | Not run |
| XM15 | Other providers | Not run |
| XM16 | Windows shells, and a PowerShell 5.1 prompt file | Not run |
| XM17 | Scheduled chat, after X6, A12, A14 and on Windows A19 | Not run |

Note for every Codex step: a throwaway `CODEX_HOME` must not live under the system temporary folder. There Codex 0.177.4 warns that it cannot create its helper binaries. Put it in a folder of its own elsewhere.

## Facts to confirm on real CLIs

The facts are those of section 12 of the roadmap, with its own ids. Each confirmed fact names the CLI version and the host it was checked on.

| Fact | What it asks | Status |
| --- | --- | --- |
| XF1 | Codex `-m` and `-c model_reasoning_effort` on launch, resume, `exec`, `exec resume` and through the bridge | Partly confirmed |
| XF2 | The Codex effort levels the installed version accepts | Partly confirmed |
| XF3 | The model id behind the GPT-6-Astra footer | Confirmed |
| XF4 | Codex `config.toml` stays byte-identical | Partly confirmed |
| XF5 | Codex shell loopback under the default sandbox, and approval without a policy change | Open |
| XF6 | Codex's shell tool sees the helper variables | Open |
| XF7 | Codex honours `-c developer_instructions`, and reads `AGENTS.md` from `CODEX_HOME` | Partly confirmed |
| XF8 | Each CLI's tool time limit, and whether a timed-out call repeats. Sets each provider's wait cap | Partly confirmed (Codex only) |
| XF9 | Which shell each CLI uses on Windows | Partly confirmed (Codex only) |
| XF10 | Claude runs read verbs without asking and asks for the rest in manual mode | Open |
| XF11 | A Claude permission dialogue during an ask turns status to `waiting_input` before the turn ends | Open |
| XF12 | Codex and OpenCode folder trust questions | Open (help text only) |
| XF13 | OpenCode `--model provider/model#variant` and an `instructions` entry | Open |
| XF14 | Terms of Gemini CLI, Antigravity and OpenCode for this use, read by the owner | Open |
| XF15 | Claude `--model` and `--effort` leave account settings unchanged | Open |
| XF16 | An MCP server Codex starts runs outside its shell sandbox | Open |
| XF17 | Provider read-only modes Puddle could set per launch | Open (help text and one live exec) |
| XF18 | Mapping a loopback port to a PID on Windows, and its cost | Open |

### Fact results so far

Host: Windows 11. CLI: codex-cli 0.177.4, an unpacked test copy, not a global install. Nothing has run on Linux, and no other CLI has been checked. The offline steps used a throwaway `CODEX_HOME` and no sign-in: the help text of `codex`, `exec`, `resume`, `exec resume`, `debug` and `queue`, the bundled catalogue from `codex debug models`, and the prompt preview from `codex debug prompt-input`. Two live `codex exec` launches then ran on the kept test account, one with `high` and one with `bogus` as the effort, in a throwaway folder with a read-only sandbox and with agent variables dropped from the Codex process. Neither completed a turn. The server refused the `bogus` one, and the `high` one stopped at the test account's workspace spend cap. So the resume steps did not run.

| Fact | Status | Result | How observed | Still open |
| --- | --- | --- | --- | --- |
| XF1 | Partly confirmed | `-m` exists on the top level, `exec`, `resume` and `exec resume`. There is no effort flag, so effort goes only as `-c model_reasoning_effort=<level>`. `-c` is labelled "Deprecated" and still works. On `exec` with `-m gpt-6-astra -c model_reasoning_effort=high` the rollout's turn context recorded `model: gpt-6-astra` and `effort: high`, so both take effect and that record is an exact read-back. `-p, --profile <name>` layers `<CODEX_HOME>/<name>.config.toml` and is the fallback if `-c` goes | help text, live exec | a completed turn, `exec resume` with and without overrides, an interactive launch, `resume`, and the lifecycle bridge. Blocked until the test account can spend again |
| XF2 | Partly confirmed | Levels differ per model. Most models take low, medium, high, xhigh and max, most also take `ultra`, `gpt-6.3-astra` also takes `persistent`, and none takes `minimal`. `ultra` and `persistent` are missing from the shared list. The CLI does not check the level: `-c model_reasoning_effort=bogus` reached the server, which refused with 403 "This reasoning level isn't available for the selected model in your workspace.", exit code 1. `high` passed that check for `gpt-6-astra` | catalogue, live exec | which levels the owner's workspace accepts per model. The catalogue is the bundled one, not what the plan may use |
| XF3 | Confirmed | `gpt-6-astra` is the id behind the footer name GPT-6-Astra. Two newer Astra models exist, `gpt-6.2-astra` and `gpt-6.3-astra`. "High thinking" maps to `-c model_reasoning_effort=high` | catalogue | nothing for this version |
| XF4 | Partly confirmed | The throwaway home never gained a `config.toml` through the offline `-c` runs. On the live account folder `config.toml` kept the same SHA-256 digest before and after both `exec` launches | catalogue and prompt preview runs, live exec | the digest check on an interactive launch and on `resume` |
| XF7 | Partly confirmed | The prompt preview shows `-c developer_instructions="..."` as an extra developer message part, with the built-in instructions kept. An `AGENTS.md` in `CODEX_HOME` and another in the working folder both appear in one user message, the home file first | prompt preview | the same through the lifecycle bridge and on `resume`. `-c` is labelled deprecated, which affects this channel too |
| XF8 | Partly confirmed, Codex only | Every model uses the `unified_exec` shell type. A long command yields with a cell id and the model polls it with `wait`, whose `yield_time_ms` defaults to 10000. So a long wait is not one blocking call with a hard limit | catalogue, prompt preview | Codex's real limit and whether a yielded call repeats, which need a live turn. Every other CLI |
| XF9 | Partly confirmed, Codex only | Codex names its shell as `powershell` on Windows, so a Codex caller on Windows must get the PowerShell command form | prompt preview | every other CLI. Linux is not relevant to this fact |
| XF12 | Open (help text only) | `codex exec` and `codex exec resume` list a `--trust` flag that saves trust for the project and for future chats. So Codex keeps a trust record per project. Puddle never passes the flag | help text | whether Codex asks a trust question in a new folder and where it records the answer. OpenCode |
| XF17 | Open | The help lists `-s read-only` as a per-launch read-only sandbox. The live `exec` recorded `sandbox: read-only` in its turn context | help text, live exec | whether it stops every write, Claude Code's plan mode, OpenCode and Gemini CLI |

Also seen: the fresh home's permission profile is "managed" with read-only file access. `codex queue --thread <id> --message <text>` can queue a message for an existing session, untested. A failed `exec` still leaves a chat with a thread id on disk. The spend cap text, "You hit your spend cap set by the owner of your workspace. Ask an owner to increase your spend cap to continue.", with exit code 1, is a new limit fixture for Codex accounts. Codex has its own collaboration tools that start sub-agents with a model and effort.

## Automated coverage

X0 adds no code and no test. Its gate is the existing lint and token checks.

### X2, 2026-12-21

Built: application 28.94. Creation and `PUT /api/sessions/:id/agent-settings` refuse an effort the agent does not take with the chosen model with 400 `effort_unsupported`, after the catalogue check and before the runtime release check, so nothing is stored or launched. `details.efforts` names the efforts it takes. A catalogue model may carry its own `efforts`. The rule is `effortsFor` in `packages/shared/src/api/agents/launch-options.ts`: a listed model's own list, else the adapter's, and for a model the catalogue does not list, or no model, the union of every listed level. The daemon check is `checkEffort` in `packages/daemon/src/sessions/launch-options.ts`, called by `checkLaunchOptions` and `checkAgentSettings`. The details schema is `effortUnsupportedDetailsSchema` in `packages/shared/src/api/agents/sessions.ts`. No migration and no runtime change. Claude Code and Antigravity list every shared level, so no choice they accepted before is refused. No adapter has a per-model list yet: Codex's is X4. Where this differs from the plan is in the roadmap's X2 deviation note.

Tests and what each proves:

- `daemon/test/sessions/launch-options-effort.test.ts` (11 tests, in the daemon Windows gate). A fake adapter with an empty effort list refuses every effort on create, with or without a model, creates no session and launches nothing, and still takes a model alone. On agent-settings it refuses an effort with or without a model, stores nothing and takes a model alone. Claude Code's own catalogue accepts `opus` with `high` on create and on agent-settings. The refusal names the allowed efforts in `details.efforts` and in its message. A fake adapter with per-model lists refuses a level its chosen model lacks, naming that model's list, and accepts one it has, on both paths. A listed model without its own list takes the adapter's list. An unlisted model and a create with no model are checked against the union of the listed levels, in the shared order. The effort refusal comes before the 409 of a release without `launchOptions: 1`. Clearing both passes for a per-model and an empty catalogue. A create with no choice stores neither field and launches once. Written before the source, 7 of the 11 failed because nothing refused the effort ("promise resolved instead of rejecting", "expected function to throw"), and the 4 guards passed.
- `shared/test/launch-options-efforts.test.ts` (5 tests). The protocol is 28.94. A model entry keeps its own `efforts` through `agentLaunchOptionsSchema`, `agentTypeSchema` and `agentSettingsSchema`, and the key is optional. A per-model effort outside the shared list, or a list longer than the shared list, is refused. `effortsFor` picks the model's own list, else the adapter's, else the union in the shared order, and keeps a plain adapter list as it is. The details schema takes only `{efforts}` with shared levels. Before the source all 5 failed.
- `shared/test/api.test.ts` now pins 28.94.
- `daemon/test/sessions/launch-options.test.ts` chose `low` and `max` on a fake catalogue that listed only `high`. Its catalogue now lists the three levels the tests choose, and every test is otherwise unchanged.

Runs on 2026-12-21. Windows 11: `pnpm typecheck` and `pnpm lint` pass. The new daemon file with `launch-options`, `launch-preflight`, `session-agent-settings-route`, `agents-routes`, `launch-options-access` and the migration `launch-options-fallback` tests pass, 7 files, 62 tests. `@puddle/shared` passes, 795 passed and 17 skipped. The web `chat/header/agent-settings` test passes, 18 tests. Linux clone (Ubuntu 24.04 in WSL): typecheck and lint pass, the same 7 daemon files pass, 62 tests, and `@puddle/shared` passes, 747 passed and 65 skipped.

### X2 review fixes, 2026-12-21

One review finding was checked and it was real: no test sent the effort refusal through a route and read `details.efforts` from the reply body. The behaviour was right, so the fix is a test.

- `daemon/test/http/session-agent-settings-route.test.ts` has two new cases. With a fake catalogue that lists only `low`, `PUT /api/sessions/:id/agent-settings` with `high` answers 400 `effort_unsupported`, `effortUnsupportedDetailsSchema` reads `{efforts: ['low']}` from `error.details` and the stored effort stays `low`. `POST /api/sessions` with `high` answers the same, creates no session and launches nothing. Written first, both failed with a ZodError on undefined `details`, because the test's own error handler dropped them.
- The envelope `http/app.ts` sends for an `ApiError` is now `apiErrorBody` in `daemon/src/http/errors.ts`. `app.ts` and this test both use it, so the test reads the envelope the daemon really sends. The reply is byte for byte the same as before.
- The route test passes on Windows and is now in the daemon Windows gate.

Runs on 2026-12-21. Windows 11: `pnpm typecheck` and `pnpm lint` pass. The route test, `launch-options-effort`, `http/app`, `continue-capacity-route` and `storage/storage` pass, 5 files, 43 tests. Linux clone (Ubuntu 24.04 in WSL): the same 5 files pass, 43 tests.

Not tested: the reply through the full `buildApp` stack with auth and admission middleware. `http/app.test.ts` covers that stack for other errors.

### X3, 2026-12-21

Built: `RUNTIME_AGENT_CAPABILITIES.json` gains an optional `launchOptionAgents`, the adapter ids whose model and effort the release's owner passes on. `puddler --agent-capabilities` writes it from the default adapters that declare a `launchOptions` catalogue (`ownRuntimeAgentCapabilities`), today `claude-code` and `antigravity`. `selectedReleaseLaunchOptions(home, agent)` and `RuntimeLauncher.launchOptionsSupported(agent)` take the agent id, and `SessionService` passes the adapter's id on create, agent-settings (read and write), resume, restart and migrate. A release without the list counts as Claude Code and Antigravity when it declares `launchOptions: 1` (shared `LEGACY_LAUNCH_OPTION_AGENTS` and `releaseHonoursLaunchOptions`). Any other agent gets the existing 409 `launch_options_unsupported` before anything is written. No application minor, no migration and no runtime protocol change: one open-schema field with a `PROTOCOL.md` entry. Today no adapter outside the legacy pair has a catalogue, so no choice the owner could make before is refused. Where this differs from the plan is in the roadmap's X3 deviation note.

Tests and what each proves:

- `daemon/test/runtime/launch-option-agents.test.ts` (10 tests, in the daemon Windows gate). The session service runs with a launcher whose `launchOptionsSupported` is the real `RuntimeLauncher` reading a metadata-only selected release, and a recorded launch that never dispatches. With `launchOptionAgents: ["claude-code"]` a fake adapter with id `codex` and a catalogue is refused with 409 on create, with and without an effort, creates nothing and launches nothing, and a choice-free Codex create is unchanged. On agent-settings the same Codex chat reads `runtime_outdated`, a model or an effort is refused with 409, nothing is stored and clearing both passes. A Claude Code choice is accepted on create and on agent-settings, and the launcher is asked only with `claude-code`. A Codex chat created with a model while the release named Codex is refused on resume with 409 once the selector moves to a release naming only Claude Code, and keeps its model and its `exited` status. A release with only `launchOptions: 1` accepts Claude Code and Antigravity and refuses Codex and OpenCode, and without that flag refuses all three. A missing file, a cut or oversized file, a mismatched version, and a list that is a string, holds an empty id or a number, or has 65 entries refuse every agent, as does a home with no selected release. The metadata this build writes lists exactly the default adapters with a catalogue, parses back unchanged and accepts each of them and no other, and metadata written without a list has no field. Written before the source, 6 of the 10 failed: create and resume resolved instead of rejecting, agent-settings read `available`, the pre-X3 release accepted Codex, the malformed lists read as true and the generated field was undefined. The 4 that passed are guards: the Claude Code acceptance, a release without the flag, no selector and metadata written without a list.
- `daemon/test/runtime/lifecycle/agent-capabilities.test.ts` now passes `claude-code` to `selectedReleaseLaunchOptions`. Every case is otherwise unchanged.

Runs on 2026-12-21. Windows 11: `pnpm typecheck` and `pnpm lint` pass. The new file and the importers of the changed modules pass, 14 files, 218 passed and 1 skipped: `agent-capabilities`, `session-agent-settings-route`, `peers/helper-assets`, and under `sessions/` `account-env-runtime`, `artifacts/chat`, `launch-options-effort`, `launch-options`, `launch-preflight`, `runtime-provider`, `snapshot-launch`, `unattended-env`, `unstarted-resume` and `migration/launch-options-fallback`. `@puddle/shared` passes, 795 passed and 17 skipped. Linux clone (Ubuntu 24.04 in WSL): typecheck and lint pass, the same 14 files pass, 219 tests, and `@puddle/shared` passes, 747 passed and 65 skipped. No Windows e2e archive was rebuilt: no e2e file reads the new field, and `pnpm build` was not run.

### X3 review fixes, 2026-12-21

One review finding was checked against the code and it was real. The session service checked the selected release for the agent on create, agent-settings, resume, restart and migrate, but `RuntimeLauncher` did not check the release it pins for the launch. A selector moved in between, for example by a rollback, to a release that does not name the agent would have let its owner drop the stored model or effort without an error. The launcher now refuses a launch whose provider carries a model or an effort with 409 `launch_options_unsupported` when the pinned release does not honour a choice for that provider id (`releaseLaunchOptions` in `runtime/lifecycle/agent-capabilities.ts`, the same rule as `selectedReleaseLaunchOptions`). The refusal comes before the caller's guard, before intent and before dispatch, beside the existing `accountEnv` and `listedProvider` checks. A launch without a choice is unchanged, and fixture configurations run this build's own owner, which needs no check.

Test: `daemon/test/runtime/lifecycle/launcher.test.ts` gains "refuses a model or effort the pinned release does not honour for the agent before recording intent" (in the daemon Windows gate). `launchOptionsSupported('codex')` reads true against a release naming Claude Code and Codex, then the selector moves to a release naming only Claude Code. A Codex launch with a model, and one with an effort, are refused with 409, with no guard call, no intent, no dispatch, no owner and no new runtime folder. A Claude Code launch with both and a Codex launch without a choice reach the caller's guard. Before the fix it failed with `expected Error: Not refused to match object { status: 409 }`: the Codex launch passed the pin and reached the guard.

Runs on 2026-12-21. Windows 11: `pnpm typecheck` and `pnpm lint` pass. The 23 importers of `launcher.ts` and `agent-capabilities.ts` in the daemon Windows gate pass, 249 passed and 9 skipped. Linux clone (Ubuntu 24.04 in WSL): typecheck and lint pass, and all 27 importing test files with `runtime/lifecycle/terminal-launch.test.ts` pass, 28 files and 302 tests. No e2e archive was rebuilt: no e2e launch carries a model or effort.

### X9, 2026-12-21

Built: the pinned peer helper `packages/daemon/src/peers/helper/puddle-peer.mjs`, helper number 1, with every verb and request shape of roadmap 3.11. `scripts/build-peer-helper.mjs` generates `packages/daemon/src/peers/helper/assets.ts` and `--check` finds drift. `runtimeAgentAssets` in `runtime/execution/agent.ts` merges it with each adapter's own helpers before the single pin, so every agent launch, Codex included, has the three helper variables. `RUNTIME_AGENT_CAPABILITIES.json` gains `peerHelper: 1` (shared `PEER_HELPER_VERSION`). No application minor, no migration and no runtime protocol change. No route serves `/agent-peer` yet and nothing writes `peer-route.json`, so in a real chat every verb exits 8 "not set up" until X10 and X11.

Tests and what each proves:

- `daemon/test/peers/helper-assets.test.ts` (56 tests, in the daemon Windows gate). The digest is pinned per helper number, and the number in the file, the shared constant and the release metadata agree. The generated module equals the generator's output. For each of the five default adapters the merged set holds the helper, stays within 16 files, 512 KiB a file and 1 MiB, and pins. An adapter that declares the helper's name is refused. The helper imports only `node:` modules, has no dynamic import or `require` and reads no environment variable. It reads its own route file and ignores one that `PUDDLE_AGENT_HELPER_DIR` names, and outside `runtimes/<id>/helpers` or without a route file it exits 8 with nothing sent. Every request carries `Puddle-Peer-Helper: 1` and the bearer token, with the probe first. A probe with no reply key or a wrong one leaves the probe as the only request. 409 `helper_outdated`, a probe that does not list number 1 and a 404 with no known code exit 8. The request id is on standard error, a given one verbatim, also when the connection drops. A lost reply, a 401 after the body was sent, 409 `grant_changed` and a 500 each give one observe call, no second send and exit 7. A port nothing listens on exits 8 with no request id printed. A prompt on the command line is refused with exit 2. `--prompt -` reads standard input. A UTF-8 BOM with CRLF, lone CR, UTF-16LE with a BOM, UTF-16BE with a BOM and a tab reach the server as LF text. A bell, an escape sequence, a C1 control and a NUL refuse with `prompt_control_bytes` and the offset, text that is not UTF-8 refuses the same way and a prompt over 60 KiB refuses with `prompt_too_large`, all with nothing sent. Exit codes 0, 2, 3, 4, 5, 6, 7 and 8 each appear, with the ask statuses of 3.11 and a `retry after` line. A child grant may only run whoami, guide and report, a caller grant may not report, and a report over 16 KiB refuses. A reply is fenced with one fresh 16-hex nonce in both lines, different on each run, a body line starting with `---` is indented, titles lose quotes and newlines and are cut to 80 characters, and a completed reply is acknowledged once. `--json` prints the exact body. `consult` starts, asks, prints the reply and stops the child unless `--keep`, each step with its own request id. `steer` sends no new ask when the interrupted ask does not settle in 15 s. The request bodies of `set`, `stop --all`, `interrupt`, `relay`, `move` and `start` are fixed. Against a stub helper 54 of the 56 fail, the two that pass being the import check and the generator comparison.
- `daemon/test/runtime/peer-helper-pin.test.ts` (1 test, in the daemon Windows gate). A Codex launch gets the three helper variables in its command and in its lifecycle bridge's environment, `assets.json` lists only `puddle-peer.mjs`, the arguments are the adapter's own, the environment is the one without helpers plus exactly those three and the signal pair, and `launch.json` is the same bytes. Before `agent.ts` merged the helper it failed on the missing `PUDDLE_AGENT_HELPER_DIR`. The Codex bridge is a recorder that refuses, so no Codex binary runs.
- `shared/test/peer-helper-capability.test.ts` (3 tests). `peerHelper` is written and read back, is optional for older releases and accepts only a positive integer.
- `daemon/test/agents/antigravity/lifecycle.test.ts` now expects `puddle-peer.mjs` beside `puddle-signal.mjs` in `assets.json`.

Runs on 2026-12-21. Windows 11: `pnpm typecheck`, `pnpm lint` and `pnpm build` pass. The two new files pass (57 tests). The existing importers of `agent.ts` and the capabilities in the gate (antigravity lifecycle, history launch-unchanged, agent-capacity, agent-launch-opts, limit, provider-status, resume-status, agent-capabilities, assets) pass, 47 passed and 1 skipped. `@puddle/shared` passes, 790 passed and 17 skipped. Linux clone (Ubuntu 24.04 in WSL): typecheck and lint pass. The two new files with antigravity lifecycle, launch-unchanged, assets, agent and agent-capabilities pass (89 tests). agent-capacity, agent-launch-opts, launch-options, limit, prompt-signal, provider-status, resume-status, claude-code native-jobs, opencode native-switch and the history skill assets pass, 52 passed and 3 skipped in two skipped files. `@puddle/shared` passes, 742 passed and 65 skipped.

### X9 review fixes, 2026-12-21

Six review findings were checked against the helper and all six were real. Helper 1 took the fixes before any release, so its number stays 1 and its digest pin was replaced (roadmap X9 deviation, "X9 review fixes").

- `consult` sent a stop after `owner_took_over` or `owner_answered`. It now prints that the owner holds the chat and sends no stop. Test: "consult never stops a child the owner holds" for both statuses, exit 6 and no `POST .../stop`. Both failed before the fix.
- The request id test could not fail. A new test holds the POST until `request: <id>` has reached the test's live standard error, with a 5 s bound used only to fail. With `note()` moved after the exchange by hand it failed (`expected false to be true`), and it passed again once the file was restored.
- `steer` dropped a reply that completed during its cancel. It now prints it fenced and acknowledges it before the new ask. Test: the settle read returns `completed`, and the calls are open asks, cancel, settle read, ack, new ask. It failed before the fix.
- `start` with a prompt exited 0 when the start reply had no `chat_id`, and `consult` exited 7 silently. Both now print `error uncertain:` with the request id and exit 7, sending no ask. Tests for both verbs failed before the fix.
- `start`, `set` and `move` now wait up to 90 s for their reply, every other call 20 s. Not tested: it needs a real wait longer than 20 s and the helper takes no injected clock, since it reads no environment variable. The roadmap deviation records the bound later routes keep within.
- `--json` printed several documents for composites and after a lost reply. It now prints one. Tests: `ask` gives `{ ask, wait }`, `start` with a prompt gives `{ start, ask, wait }`, a lost `stop` gives `{ error, observed }`, and a refusal gives `{ error }`. The first three failed before the fix, the last guards the existing shape.

Runs on 2026-12-21. Windows 11: `pnpm typecheck` and `pnpm lint` pass. `helper-assets.test.ts` (66 tests), `peer-helper-pin.test.ts` and the Antigravity lifecycle test pass, 77 tests. Linux clone: typecheck and lint pass, and the same three files pass, 77 tests. No e2e archive was rebuilt, since no e2e file runs the helper.

### X8, 2026-12-21

Built: migration 061 adds `peer_links` with the columns of roadmap section 9. `PeerLinkStore` (`packages/daemon/src/db/stores/peer-links.ts`) reads a row, a chat's position (no row: its own root at depth 0), a caller's row by request id, and the starts and moves of a tree in the 24 hours before a given time. `peerCreationCaller` (`packages/daemon/src/peers/creation-caller.ts`) is the `SessionCreationCaller` of a peer start or hand-over move: it writes the row inside the session insert transaction and binds only a runtime of that placement and profile. `RuntimeStore.automatedLaunch` names a chat a peer started `peer` (since the review fixes below, a `child` row or a `move` row with a caller), so its runtimes get no history grant. No wire change, no application minor and no runtime change. Nothing writes a row yet: the start and move routes are X12 and X16. Where this differs from the plan is in the roadmap's X8 deviation note.

Tests and what each proves:

- `daemon/test/peers/peer-links.test.ts` (12 tests, in the daemon Windows gate). The row and the session commit together through `SessionStore.create`. A refused record (a caller in another profile, an unknown caller or source, an intent naming another profile, a used request id, a failing authority check, a chat named as its own caller) leaves neither the session nor the row, and a failed session insert leaves no row. A digest that is not 64 hex is refused before anything. Depth is the caller's plus one under the caller's root, to depth 2. A continuation copies its source's caller, depth and root, a depth-0 continuation keeps the old root with no caller, and its children and its own continuation count against that root. A chat with no row is its own root at depth 0, an unknown chat has no position. The daily counts read only the 24 hours before the given time (a row exactly 24 hours old is out), key on the stored root and never on a caller, and use the root index. The only foreign key is the row's own session, cascading only with that session row. No table points at `peer_links` and no trigger of another table writes it. Deleting a puddlang spawn and its run leaves the row. Updating the root, depth, kind, profile or time is refused, while stop, takeover and report columns can be set. `bind` refuses a runtime of another placement or profile. A schema-60 database migrates to an empty table. Before the store existed the file failed at import.
- `daemon/test/history/peer-launch-no-grant.test.ts` (1 test, in the daemon Windows gate). Real stores and a real `HistoryGrants`: a child created through the peer creation caller, first launched with the caller bound and then resumed without it, is `peer` for both runtimes and gets no route file, while the owner's chat that started it gets its grant. Before `automatedLaunch` read `peer_links` it failed with `expected null to be 'peer'`.
- `daemon/test/db/runtime-automated-launch.test.ts` gains a case: every runtime of a peer placement is `peer`, the caller stays the owner's, and a spawn row of the same placement is read first.

Runs on 2026-12-21. Windows 11: `pnpm typecheck` and `pnpm lint` pass. The three files above with the migration tests in the gate (agent mode, compilation defaults, db, default base, huddle, huddle session feed, window arrangements), history grants, history launch-unchanged and profile deletion pass, 13 files, 109 passed and 2 skipped. Linux clone (Ubuntu 24.04 in WSL): typecheck and lint pass, and the three files with the migration tests, history grants and profile deletion pass, 18 files, 178 tests.

### X8 review fixes, 2026-12-21

Four review findings were checked against the code and all four were real.

- A `move` row stored its request id under the caller it inherits from its source, which did not send the move. Two siblings moving with the same id collided, a parent's start with an id a child used for a move was deduplicated against that move, and a root's move had no key. A move row now keeps `request_id` null, and `PeerCreationIntent` takes `requestId` on `child` only. `peer_moves` (X16) keeps a move's requester and request id. No migration was needed, because SQLite never matches a null in the unique pair.
- `automatedLaunch` named every chat with a row `peer`, which went beyond "chats a peer started" (roadmap 3.18, open question 9). It now names only a `child` row or a `move` row with a caller. The owner's root chat handed over and an `adopted` chat keep their history grant.
- SPEC said every row is written through the creation caller. It now says child and move rows are, and adopted rows (X31) are written by the adopt route for a chat that already exists. The store's comments say the same.
- This record left out the Linux run of X8 and said nothing had run on Linux. The run above is from its log, and "Not tested" now names what has not.

Tests: `peer-links.test.ts` gains "keeps no request id on a continuation" (two siblings move with one id, a parent's start and a move reuse each other's id, a root's move has no id). Before the fix it failed with `Peer request id already used by this caller`. `runtime-automated-launch.test.ts` gains a case where a child's continuation is `peer` and a root `move` row and an `adopted` row are not. Before the fix it failed with `expected 'peer' to be null`.

Runs on 2026-12-21. Windows 11: `pnpm typecheck` and `pnpm lint` pass. `peer-links.test.ts` (13 tests), `runtime-automated-launch.test.ts` (8 tests), `peer-launch-no-grant.test.ts`, `security/history-grants.test.ts`, `history/launch-unchanged.test.ts` and `runtime/controller/history-grants.test.ts` pass, 6 files, 59 passed and 1 skipped. Linux clone: typecheck and lint pass, and the same 6 files pass, 60 tests.

### X29, 2026-12-21

Built: an owner that declares `promptAnswerKeepsTurn: 1` in `RUNTIME_AGENT_CAPABILITIES.json` keeps a running exact ask open when the owner approves the open permission dialog through `answer-prompt`. The digit is still typed once, the prompt is still retired as a notice, and the turn's own reply settles the ask. A deny, and free typing in the agent terminal, still end the ask as human input, huddle asks included. The owner's two input paths call `packages/daemon/src/runtime/execution/agent-input.ts`. `InteractiveControl.answeredPrompt` finishes no ask, marks no draft and does not interrupt the native turn. The daemon reads the field from the release a live owner's binding pinned with `runtimePromptAnswerKeepsTurn`, and `RuntimeLauncher.promptAnswerKeepsTurn` reads a fixture launch as this build's own owner. Nothing in the daemon acts on the reading yet (X17). No application minor, no migration and no runtime protocol change: one open-schema field with a `PROTOCOL.md` entry. Where this differs from the plan is in the roadmap's X29 deviation note.

Tests and what each proves:

- `daemon/test/runtime/prompt-answer-keeps-turn.test.ts` (12 tests, in the daemon Windows gate). The owner's real `InteractiveControl` and `RuntimeTurns` run over an in-memory journal with fake timers, and an exact ask is accepted by a `turn_start` with its prompt hash. An owner without the capability ends the ask on an approve as `interrupted` with "Human input interrupted the automated turn", and the reply that follows settles nothing. An owner with it keeps the ask running past the 15 s acknowledgement bound, writes nothing for the answer, admits no new ask meanwhile, and the turn's completion settles it `completed` with the reply. A huddle ask is kept the same way. A deny ends the ask. The default follows this build, which declares the capability. Typed human input still ends the ask, also for a huddle ask and also when the owner holds no agent, and writes no interrupt byte. The daemon's reader returns false for a binding pinned to a release without the field, with no file, an unreadable file, a value other than 1, metadata of another build, another protocol or a missing release folder, and true for a release that declares it. A fixture launcher reads true. Written before the source, the file failed at import. With the source in place and the approve path routed to human input by hand, the three keeping tests failed with `expected 'interrupted' to be 'running'`, and passed again once the file was restored.
- `shared/test/prompt-answer-capability.test.ts` (3 tests). The field is written as 1 and read back, is optional for older releases and accepts only the literal 1. Written after the shared source.

Runs on 2026-12-21. Windows 11: `pnpm typecheck` and `pnpm lint` pass. The new file with the importers of the changed modules in the gate pass, 14 files, 175 passed and 7 skipped: `execution/turns`, `agents/interactive-agents`, `agents/interactive/native-turns`, `lifecycle/agent-capabilities`, `launch-option-agents`, `lifecycle/launcher`, `peer-helper-pin`, `peers/helper-assets`, `execution/agent`, `controller/prompt-answer`, `sessions/prompt-answer-service`, `http/session-prompt-answer-route` and `execution/turn-control`. `@puddle/shared` passes, 798 passed and 17 skipped. Linux clone (Ubuntu 24.04 in WSL): typecheck and lint pass, and the same 14 files with the POSIX-only real-owner `execution/prompt-answer-owner` pass, 15 files and 198 tests, and `@puddle/shared` passes, 750 passed and 65 skipped. No e2e archive was rebuilt: no e2e file answers a prompt.

### X29 review fixes, 2026-12-21

Four review findings were checked against the code and all four were real.

- No test went through `RuntimeHost`: with `host.ts` routing every answer to human input again, the gate still passed. The new `daemon/test/runtime/execution/prompt-answer-turn.test.ts` (2 tests, in the daemon Windows gate) runs the real owner with native turns and prompt events. The agent terminal runs a small Node script that draws a recorded dialog and records every byte it receives. An exact ask is accepted by its `turn_start`, a permission prompt opens and `answer-prompt` approves it. The approve types `1` once after the ask's paste and Enter, retires the prompt as a notice, leaves the turn running and the turn's `turn_complete` settles it `completed` with its reply. A deny types `3` and ends the ask as `interrupted` with "Human input interrupted the automated turn", and a later reply settles nothing. With `host.ts` routing every answer to human input by hand, the approve case failed, and with every answer read as an approve the deny case failed. Both passed once the file was restored.
- An approve left no draft guard when the key could not reach a turn's dialog. `AgentControl.answeredPrompt` now returns whether a native turn is running, and `InteractiveControl` says yes only then. Otherwise, and for a control without the method, `promptAnswerInput` treats the approve as human input: a pending ask ends and no new ask is admitted until the next native turn starts. The approve inside a running turn is unchanged. If the dialog closes after the screen read while the turn goes on, the key can still land in the composer unseen. That race is not guarded, and SPEC says so.
- An approve inside a native turn no longer ends that turn's native observation. SPEC, the CHANGELOG Runtime line and `PROTOCOL.md` now say so, and a huddle Turn completed node now sees such an owner-driven turn.
- The roadmap's design text, the scenario table, D21 and X17 said any prompt answer keeps the ask. They now say an approve keeps it and a deny ends it as typed input does, still without a takeover. X17 has a dated note that its test covers both choices.

Tests added to `daemon/test/runtime/prompt-answer-keeps-turn.test.ts` (now 19 tests): an approve with no native turn running makes the control not ready and `RuntimeTurns.start` refuses a new ask until an owner turn starts and ends, an approve ends an ask the agent has not yet accepted, an approve to an agent without a control ends the ask, an owner-driven turn reports `started` then `completed` (not automated) after an approve, and `started` then `interrupted` with "Human input interrupted the native turn" after a deny, typed input or an approve on an owner without the capability. Before the fix the first three failed: the control stayed ready, and both asks stayed `running`. The observation cases passed before the fix: they pin behaviour X29 already had.

Runs on 2026-12-21. Windows 11: `pnpm typecheck` and `pnpm lint` pass. The two test files with the importers of the changed modules and the prompt answer files pass, 11 files, 94 tests: `prompt-answer-keeps-turn`, `execution/prompt-answer-turn`, `agents/interactive-agents`, `agents/interactive/native-turns`, `execution/turns`, `execution/native-turns`, `execution/turn-control`, `execution/agent`, `controller/prompt-answer`, `sessions/prompt-answer-service` and `http/session-prompt-answer-route`. Linux clone (Ubuntu 24.04 in WSL): typecheck and lint pass, and the same 11 files with the POSIX-only real-owner `execution/prompt-answer-owner` pass, 12 files, 110 tests. No e2e archive was rebuilt: no e2e file answers a prompt.

### X30, 2026-12-21

Built: `RuntimeProgrammeTurns.askFor` takes an optional wake source as its eighth argument (`TurnWakeSource`, `packages/daemon/src/runtime/controller/turns/wake.ts`). With it an open exact ask waits for the settle event of its turn, or a fallback read that starts at 100 ms and doubles to 2 s, whichever comes first, and the loser is cancelled. Without it the ask reads every 100 ms as before. `RuntimeResultSettles` (`packages/daemon/src/db/stores/runtime-results/settle.ts`, one per database through `resultSettles(db)`) is the wake source. `RuntimeObservationStore.writeTurn` notes each settled result to it, and it fires in a microtask, after the outermost transaction has ended, only when the committed row reads settled. Nothing is queued for a turn nobody waits on. No caller passes a wake source yet: puddlang and huddle keep the 100 ms read, and peer asks (X13) will be the first. No wire change, no migration and no runtime change. Where this differs from the plan is in the roadmap's X30 deviation note.

Tests and what each proves:

- `daemon/test/runtime/ask-settle-event.test.ts` (8 tests, in the daemon Windows gate). A real database through `programmeTurnFixture`, a fake owner connection and injected sleeps that only the test ends, so no case waits on the real clock. With a wake source the ask returns within one `setImmediate` of `saveTurn` committing the reply, with one read and its pending fallback cancelled. Over 60 virtual seconds the fallbacks are 100, 200, 400, 800, 1600 and then 2000 ms, one read follows each, and the reads stay at or below 5 plus one per 2 s. A result written past the store, so no event fires, is still returned when the pending fallback ends. A result write that rolled back wakes nothing and costs no read, and a later commit wakes the ask. A write inside an outer transaction wakes the ask once (a nesting check, see the review fixes below). An abort rejects the ask and leaves no listener and no fallback. A caller without a wake source sleeps 100 ms every time with one read after each, and a commit does not wake it. Written before the code, with the settle module in place but `askFor` and the store unchanged, all 7 failed: the injected sleep was never called, so no fallback was pending, and the asks never woke. With the code in place and the store's note disabled by hand, the four cases that need the event failed with `expected { done: false }`. With the no-wake loop changed by hand to double its delay, the guard failed with `expected 200 to be 100`. Each passed again once the file was restored.

Runs on 2026-12-21. Windows 11: `pnpm typecheck` and `pnpm lint` pass. The new file with every gated test that imports `programme-turns.ts`, `runtime-observations.ts`, `runtime-results/` or the programme turn helpers pass, 8 files, 80 tests: `ask-settle-event`, `http/agent-history-routes`, `puddlang/outcomes`, `daemon-adoption`, and under `runtime/controller/programmes/` `host-result-capacity`, `scripted-providers`, `turn-retention` and `programme-turns`. Linux clone (Ubuntu 24.04 in WSL): typecheck and lint pass, and the same 8 files with the huddle importers outside the Windows gate pass, 16 files, 124 tests. The huddle files are `huddle/operations/dispatcher`, `turn-store`, `agent-turns`, `lifecycle/service`, and under `spawns/` `cleanup-handoff`, `dispatcher`, `service` and `worker-roundtrip`. No e2e archive was rebuilt: no e2e file asks.

### X30 review fixes, 2026-12-21

A review found that the case named "fires after the outermost transaction commits" could not tell a wake inside the transaction from one after it. The ask's continuation is a promise callback, so it runs only after a synchronous transaction ends whatever the settle event does. Its extra read count was always equal and proved nothing. The case is now a nesting check only: a result written inside an outer `db.transaction` wakes the ask once and leaves no waiter. Rollback safety is still shown by the rolled-back case. A new case holds a manual `BEGIN` across an await, writes the completed result, and shows that the settle event does not wake the ask while the transaction is open, costs no read, and that after `COMMIT` only the pending fallback returns the ask. With the `inTransaction` check in the settle flush removed by hand, that case failed with `expected true to be false` on `ask.done`: the flush read the uncommitted row on the same connection and woke the ask. It passed again once the file was restored. The test file now has 8 cases. No product code changed.

Runs on 2026-12-21. Windows 11: `pnpm typecheck` and `pnpm lint` pass, and `ask-settle-event` passes, 8 tests. Linux clone (Ubuntu 24.04 in WSL): typecheck and lint pass, and `ask-settle-event` passes, 8 tests. Only the test file changed, so its importers were not run again.

## Not tested

Everything but the automated tests of X2, X3, X8, X9, X29 and X30. X30's wake source has no caller yet, so no real ask has been woken by it, and its cost has not been measured on a running daemon (X23, XM0). No other package has been built and no manual step has been run. No route writes a `peer_links` row yet, so the store has run only in tests, and the remote-lease column rule 9 of roadmap 3.3 needs is not built (X10). The helper has not run inside a real agent chat, against a real daemon route or through Claude's, Codex's or OpenCode's shell tools, and no Windows e2e archive was rebuilt for it. Only XF3 is confirmed, and only for codex-cli 0.177.4 on Windows. The other facts above are partly confirmed or open. X2's per-model rule has run only against fake catalogues: no real adapter declares per-model efforts until X4, and the web pickers do not use `effortsFor` yet. No refusal has been seen through a real create from the UI. X3 has run only against metadata-only release folders: no packaged archive was built to read `launchOptionAgents` from a real `puddler --agent-capabilities`, and no real Codex choice exists to refuse until X4. X2's, X3's, X8's, X9's and X29's automated tests ran on Linux too, but no fact of "Facts to confirm on real CLIs" has been checked on Linux, and the helper has not run against a real agent CLI there. X29 has run only against the owner's real control and turn store in process, with fake timers, and against the real owner with a recorded dialog drawn by a script in its agent terminal: no real Claude dialog has been approved during an exact ask (XM8), no launch installs prompt hooks yet, and nothing in the daemon acts on its reader until X17. Whether a deny is followed by a reported turn end is not checked, so a deny still ends the ask. An approve whose dialog closes after the screen read while the turn goes on is neither guarded nor tested.

Known limits of the design itself, to be restated in SPEC by X24:

- The tree, depth, takeover and per-chat switch hold only against a model that uses the helper. A chat that reads another runtime's `peer-route.json`, or opens the host control endpoint, acts as the owner's OS user (roadmap 2.7, 3.1). X33 would narrow this.
- Read access is a request the child is told, shown as "read (requested)", and is not enforced unless open question 20 is answered "narrow".
- `waiting_owner` is probable, not exact, while Claude's prompt hooks are off (roadmap 2.8).
- Any tree limit the owner sets counts only chats Puddle starts. Sub-agents that Codex or Claude Code start inside themselves are outside it (roadmap 3.1).
- Puddle sets no limit by default, so one chat can start as many chats as it likes. What still bounds a runaway tree is the host's memory admission for new runtimes, each provider's own subscription limit, the owner's kill of a tree and any limit the owner sets (roadmap D25).
