# Acceptance: responsiveness, idle cost and shutdown

The plan is `docs/roadmap/responsiveness.md`. This file records what was built, what was run and what could not be tested.

## Status

| package | state | notes |
| --- | --- | --- |
| L1 overlay paint and motion | not started | |
| L2 account usage answers at once | not started | |
| L3 one login check per account | not started | |
| L4 focus and the shell | not started | |
| L5 dialogs that open at once | not started | |
| L6 no pause and no blocked loop | not started | |
| L7 the frontend server | not started | |
| L8 idle daemon and owners | not started | |
| L9 navigation and typing | not started | |
| S1 to S4 shutdown on close | waiting for the owner's answers | roadmap section 7 |

## Baseline (2026-12-08, `9c1343c2`)

Measured before any change. The method and the full table are in section 2 of the roadmap.

- Settings dialog: 279 ms from the pointer event until its animations ended, 5 frames in the first 300 ms, worst frame 60 ms. With the backdrop blur removed by an injected style: 262 ms, 15 frames, worst 17 ms. With animations cut to 1 ms: 99 ms.
- New agent dialog: 294 ms, 6 frames, worst 56 ms.
- Layouts popover: 195 ms, 17 frames, worst 17 ms.
- One return of focus to the window: about 50 ms of script in the preview.
- `claude auth status`, logged out, quiet machine: 220 to 570 ms.

Headless Chromium in WSL, software painting, development build, the UI preview with sample data. No real daemon, no real browser on the owner's machine and no release build was measured.

## Focus opt-ins

Empty until L4. One line per query that refetches on window focus, with the reason no event covers it.

## Recurring timers

Empty until L8. One line per recurring timer in the daemon, an owner or the frontend: where it starts, its interval, what one tick costs and when it runs.

## Automated coverage

Empty until L1.

## Not tested

- Nothing has been timed against a real daemon, in the owner's browser, in the desktop app or on a release build.
- The owner's report came from a machine with about 88 percent of its memory committed. That state was not reproduced for the baseline, which ran on a quiet machine.
- Whether the lag the owner saw came mostly from the dialog paint, from the reads that wait on `claude`, or from the machine is not known. The baseline shows the first two are real. It does not rank them on his machine.
