# Artifacts and schedules: acceptance

Status: the design is in [`docs/roadmap/artifacts-and-schedules.md`](../roadmap/artifacts-and-schedules.md). This is phase 4 of the continuity work. Nothing of phase 4 is built yet apart from this record. Written on 2026-12-20.

This document records what actually ships and how it was verified. Each work package updates its row, the automated coverage and the "Not tested" list in the same commit as its behaviour. Package names and dependencies follow section 10 of the roadmap.

## Status

| Package | Status | Waits for |
| --- | --- | --- |
| A0 Design and acceptance docs | done (2026-12-20), this document | nothing |
| A1 INDEX.md parser | Not built | A0 |
| A2 Artifacts navigator mode | Not built | A1 |
| A3 Artifact chat route | Not built | A0 |
| A4 Row action popover and publication history | Not built | A2, A3 |
| A5 Folder trust before huddle spawns | Not built | A3 |
| A6 Skip permissions on huddle spawns | Not built | A0 |
| A7 Unattended launch environment | Not built | A0 |
| A8 `stop-completed` cleanup | Not built | A0 |
| A9 Quiet dispatcher | Not built | A0 |
| A10 Reclaim settled huddle history | Not built | A8, A9, and the owner's recorded decision (open question 14) |
| A11 Latest run read | Not built | A0 |
| A12 Scheduled chat template and starter | Not built | A6, A8, and M0's result |
| A13 Schedule graph model | Not built | A12 |
| A14 Schedule dialogue and creation | Not built | A13 |
| A15 Schedules on the chat project home | Not built | A11, A14 |
| A16 Documentation pass | Not built | A1 to A15 |
| A17 Windows huddle owner discovery | done (2026-12-20), see "Huddle owner discovery (A17, 2026-12-20)" in [windows-native.md](windows-native.md) | nothing |
| A18 Huddle owner pipe proof on Windows | Not built | A17 |
| A19 Lift the Windows huddle refusal | Not built | A18 |
| A20a Huddle worker exit on Windows (split from A20 by A17) | Not built | A17 |
| A20 Worker termination on Windows (A20b after the A17 split) | Not built | A19 |
| A21 Restart, logoff and Fast Startup recovery on Windows | Not built | A19 |
| A22 Windows gate for the huddle suites schedules use | Not built | A18 to A21 as split (A20a and A20b), A23 and A24. Files join the gate as they pass |
| A23 Release metadata does not follow links on Windows | Not built | A17 |
| A24 Windows forms of the POSIX-only huddle tests | Not built | A17 |

## Manual acceptance script

The steps are those of section 11 of the roadmap, with its own ids. Section 11 has M5b between M5 and M6.

| Step | What it checks | Status |
| --- | --- | --- |
| M0 | Idle owner cost on Linux, before A12 | Not run |
| M1 | Versions | Not run |
| M2 | Create | Not run |
| M3 | The run | Not run |
| M4 | Finished run | Not run |
| M5 | Republish | Not run |
| M5b | Update in place | Not run |
| M6 | Pause and resume | Not run |
| M7 | Edit | Not run |
| M8 | Restart | Not run |
| M9 | Limit (optional) | Not run |
| M10 | Delete | Not run |
| M11 | Cost | Not run |

## Facts to confirm on a real Claude

The facts are those of section 12 of the roadmap, with its own ids.

| Fact | What it asks | Status |
| --- | --- | --- |
| F1 | A launch prompt given by Puddle counts as typed, so publishing needs no permission prompt | Open |
| F2 | Links use `https://claude.ai/code/artifact/<uuid>` on both accounts | Open |
| F3 | Account B cannot update A's artifact, and republishing from the local file gives a new link | Open |
| F4 | What the interactive ask observes when a turn ends at a usage limit, and so whether the execution succeeds or fails | Open |
| F5 | The trust dialogue appears for an untrusted account and not after a carry | Open |
| F6 | A Write to `artifacts/` prompts in default mode, and skip removes the prompt | Open |
| F7 | The interactive ask works on Windows through the node hook dispatcher | Open |
| F8 | Resume after a Puddle stop restores the chat on the same account and on the other one | Open |
| F9 | An idle huddle owner's memory and CPU on Windows, and whether focus reports from a terminal view count as human input | Open |
| F10 | A Windows owner's timer fires promptly after the laptop wakes from sleep | Open |
| F11 | A prompt submitted into the terminal by the huddle ask publishes without a permission prompt, in default mode and with skip on | Open |
| F12 | Whether the Windows registry `BootId` changes across a Fast Startup shutdown, and that it does not change across a sign-out | Open |
| F13 | Account B cannot read A's private artifact by its URL | Open |

## Automated coverage

None yet. A0 adds no code and no test. Its gate is the existing lint and token checks.

## Not tested

Nothing has been tested yet. No package of phase 4 is built, no step of the manual script has run and no fact has been checked on a real Claude.

2026-12-20, after A17: A17 ran the existing huddle owner, lifecycle, recovery, operations and workers suites once on Windows, with reruns of the files that timed out. It built nothing, so it adds no coverage. Its results are in "Huddle owner discovery (A17, 2026-12-20)" in [windows-native.md](windows-native.md). No live huddle owner connection, worker tree stop, reboot, sign-out or Fast Startup was exercised.
