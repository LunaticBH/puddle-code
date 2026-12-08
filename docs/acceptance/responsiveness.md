# Acceptance: responsiveness, idle cost and shutdown

The plan is `docs/roadmap/responsiveness.md`. This file records what was built, what was run and what could not be tested.

## Status

| package | state | notes |
| --- | --- | --- |
| L1 overlay paint and motion | built, checked in the preview | not timed in a real browser or a release build |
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

### L1 (2026-12-08)

`packages/web/test/dev/perf-popups.mjs`, now part of `test:preview`. Headless Chromium in WSL against the UI preview, 1440 by 900 at scale 2, light theme, median of five opens. The numbers are milliseconds.

| popup | event to node | node to end of appear | motion inside | frames in 250 ms | longest frame |
| --- | --- | --- | --- | --- | --- |
| Settings dialog | 52 | 107 | 164 | 15 | 33 |
| New agent dialog | 62 | 100 | 0 | 16 | 17 |
| Layouts popover | 12 | 99 | 150 | 15 | 17 |
| Host menu | 16 | 96 | 0 | 15 | 17 |

Before the change, measured by `.reconcile/perf/popup-timing.mjs` from the pointer event: Settings ended at 279 ms with 5 frames in the first 300 ms and a longest frame of 60 ms. The same dialog now ends its appear at about 159 ms with every frame drawn.

The script also checks that the dialog animates with `overlay-appear` for 0.09 s, that its backdrop has no backdrop filter, that every popup still opens with reduced motion and animates nothing then, and it fails when a popup does not open or opens with no overlay animation.

`packages/web/test/components/overlay-motion.test.ts` keeps the CSS times equal to `overlay-timing.ts` and fails if the dialog backdrop or a chat band gains a blur.

Neighbours run after the change and passing: `chat-scroll.mjs`, `chat-composer.mjs` and `chat-settings.mjs`.

Screenshots read: the Settings dialog in light, in light under the blue host accent and in dark. The chat with its composer band over a long transcript in light and dark, and the chat header band in dark. The dialog stays legible over the dimmed workspace with no blur. The bands are the ground colour, so no text shows through and no edge is drawn.

Blur sites in `packages/web/src`: removed from the dialog backdrop (`components/ui/dialog.tsx`) and from the chat header and footer bands (`features/chat/ChatPane.tsx`). Kept on the host peek overlay, the chat's "Latest" pill and the custom cursor, for the reasons in the roadmap's Deviations.

## Not tested

- Nothing has been timed against a real daemon, in the owner's browser, in the desktop app or on a release build.
- L1: the phone layout and the remote app were not looked at. The chat header band was not looked at over a long transcript in light. `host-peek.mjs` could not run to its end (see the roadmap's Deviations), so the host peek's shorter fade is unverified. `chat-toggle.mjs`, `chat-states.mjs` and `chat-phone.mjs` were not rerun.
- The owner's report came from a machine with about 88 percent of its memory committed. That state was not reproduced for the baseline, which ran on a quiet machine.
- Whether the lag the owner saw came mostly from the dialog paint, from the reads that wait on `claude`, or from the machine is not known. The baseline shows the first two are real. It does not rank them on his machine.
