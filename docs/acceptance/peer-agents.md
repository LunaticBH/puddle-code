# Peer agents: acceptance

Status: the design is in [`docs/roadmap/peer-agents.md`](../roadmap/peer-agents.md). Written on 2026-12-21. Built so far: this record (X0). Nothing else. The owner has answered none of the open questions in section 13 of the roadmap, so the build takes each default until he does. A second review on 2026-12-21 changed the plan, as listed under "Review notes" in the roadmap: X5 has a new goal, X11 and X13 were split, and X26 to X33, XM steps and XF17 and XF18 were added.

This document records what actually ships and how it was verified. Each work package updates its row, the automated coverage and the "Not tested" list in the same commit as its behaviour. Package names and dependencies follow section 10 of the roadmap.

## Status

| Package | Status | Waits for |
| --- | --- | --- |
| X0 Design and acceptance docs | done (2026-12-21), this document | nothing |
| X1 Fact spike on the installed CLIs | Not built | X0, and the owner signing in |
| X2 Per-adapter effort check | Not built | X0 |
| X3 Per-agent launch option capability | Not built | X0 |
| X4 Codex model and effort | Not built | X1 (XF1 to XF4), X2, X3 |
| X5 Private migration options for a model move | Not built | X2, X3 |
| X6 Puddlang and huddle spawns take model and effort | Not built | X2, X3 |
| X7 Owner settings | Not built | X0 |
| X8 Provenance store | Not built | X0 |
| X9 The pinned peer helper | Not built | X0 |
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
| X29 An owner prompt answer keeps the automated turn | Not built | X0 |
| X30 Settle event for exact asks | Not built | X0 |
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

## Facts to confirm on real CLIs

The facts are those of section 12 of the roadmap, with its own ids. Each confirmed fact names the CLI version and the host it was checked on.

| Fact | What it asks | Status |
| --- | --- | --- |
| XF1 | Codex `-m` and `-c model_reasoning_effort` on launch, resume, `exec`, `exec resume` and through the bridge | Open |
| XF2 | The Codex effort levels the installed version accepts | Open |
| XF3 | The model id behind the GPT-6-Astra footer | Open |
| XF4 | Codex `config.toml` stays byte-identical | Open |
| XF5 | Codex shell loopback under the default sandbox, and approval without a policy change | Open |
| XF6 | Codex's shell tool sees the helper variables | Open |
| XF7 | Codex honours `-c developer_instructions`, and reads `AGENTS.md` from `CODEX_HOME` | Open |
| XF8 | Each CLI's tool time limit, and whether a timed-out call repeats. Sets each provider's wait cap | Open |
| XF9 | Which shell each CLI uses on Windows | Open |
| XF10 | Claude runs read verbs without asking and asks for the rest in manual mode | Open |
| XF11 | A Claude permission dialogue during an ask turns status to `waiting_input` before the turn ends | Open |
| XF12 | Codex and OpenCode folder trust questions | Open |
| XF13 | OpenCode `--model provider/model#variant` and an `instructions` entry | Open |
| XF14 | Terms of Gemini CLI, Antigravity and OpenCode for this use, read by the owner | Open |
| XF15 | Claude `--model` and `--effort` leave account settings unchanged | Open |
| XF16 | An MCP server Codex starts runs outside its shell sandbox | Open |
| XF17 | Provider read-only modes Puddle could set per launch | Open |
| XF18 | Mapping a loopback port to a PID on Windows, and its cost | Open |

## Automated coverage

X0 adds no code and no test. Its gate is the existing lint and token checks.

## Not tested

Everything. No package beyond X0 has been built, no fact has been confirmed and no manual step has been run.

Known limits of the design itself, to be restated in SPEC by X24:

- The tree, depth, takeover and per-chat switch hold only against a model that uses the helper. A chat that reads another runtime's `peer-route.json`, or opens the host control endpoint, acts as the owner's OS user (roadmap 2.7, 3.1). X33 would narrow this.
- Read access is a request the child is told, shown as "read (requested)", and is not enforced unless open question 20 is answered "narrow".
- `waiting_owner` is probable, not exact, while Claude's prompt hooks are off (roadmap 2.8).
