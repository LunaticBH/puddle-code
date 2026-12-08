# Acceptance: responsiveness, idle cost and shutdown

The plan is `docs/roadmap/responsiveness.md`. This file records what was built, what was run and what could not be tested.

## Status

| package | state | notes |
| --- | --- | --- |
| L1 overlay paint and motion | built, review fixes in, checked in the preview | not timed in a real browser or a release build |
| L2 account usage answers at once | not started | |
| L3 one login check per account | not started | |
| L4 focus and the shell | not started | |
| L5 dialogs that open at once | not started | |
| L6 no pause and no blocked loop | not started | |
| L7 the frontend server | not started | |
| L8 idle daemon and owners | not started | |
| L9 navigation and typing | not started | |
| Shut down | planned apart, not started | `docs/roadmap/shutdown.md` |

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

### L1 review fixes (2026-12-08)

`perf-popups.mjs` now holds the decided bounds (115 ms from the node to the end of a dialog's appear, 110 ms for a popover or menu, at least 15 frames in the 300 ms after mount with none over 34 ms) and reads frame gaps from the frames' own timestamps. It runs first in `test:preview`. Two runs on a quiet machine, medians in milliseconds:

| popup | event to node | node to end of appear | frames in 300 ms | longest frame |
| --- | --- | --- | --- | --- |
| Settings dialog, 7 opens | 50 | 98 | 17 | 17 |
| New agent dialog, 7 opens | 59 | 99 | 17 | 17 |
| Layouts popover, 7 opens | 17 | 97 | 17 | 17 |
| Host menu, 7 opens | 23 | 101 | 17 | 17 |
| Settings dialog, 5 opens | 58 | 103 | 17 | 17 |
| New agent dialog, 5 opens | 62 | 99 | 17 | 17 |
| Layouts popover, 5 opens | 12 | 99 | 17 | 17 |
| Host menu, 5 opens | 18 | 94 | 17 | 17 |

Margin on the longest frame: the Settings dialog dropped one frame (33 ms) in four of its twelve opens, always 120 to 140 ms after mount, and never two in a row. The bound of 34 ms allows one dropped frame per open. The slowest single settle was 121 ms, against medians of 94 to 103.

`host-peek.mjs` runs to its end again. It checks that the overlay has a translucent ground and no backdrop filter, and that the macOS reminder fades in the shared 60 ms exit: closed at 402 to 413 ms and removed 50 to 68 ms later in three runs. A 120 ms fade fails that bound.

`overlay-motion.test.ts` gained a case that fails if the host peek overlay blurs or loses its ground. It failed on the first L1 build and passes now.

`chat-settings.mjs` gained a long transcript (`?long` on its fixture) scrolled under the header band. It asserts an item lies under the band, that the band's background is an `rgb()` colour with no alpha and that it has no backdrop filter, in light and dark, each with and without the blue host accent.

Neighbours rerun and passing: `chat-toggle.mjs`, `chat-states.mjs`, `chat-phone.mjs`, `chat-scroll.mjs` and `chat-settings.mjs`. `S typecheck` and `S lint` exit 0.

Screenshots read: the host peek on macOS in light and dark, where the host name is legible over a dimmed workspace. The chat header band over a long transcript in light, dark, light with the blue accent and dark with the blue accent. The line under the band is cut at its edge and no text shows through. The composer band over a long transcript in the same four.

Screenshots read: the Settings dialog in light, in light under the blue host accent and in dark. The chat with its composer band over a long transcript in light and dark, and the chat header band in dark. The dialog stays legible over the dimmed workspace with no blur. The bands are the ground colour, so no text shows through and no edge is drawn.

Blur sites in `packages/web/src`: removed from the dialog backdrop (`components/ui/dialog.tsx`) and from the chat header and footer bands (`features/chat/ChatPane.tsx`). Removed from the host peek overlay (`features/host/HostPeekOverlay.tsx`), which now has a translucent ground. Kept on the chat's "Latest" pill and the custom cursor, for the reasons in the roadmap's Deviations.

## Not tested

- Nothing has been timed against a real daemon, in the owner's browser, in the desktop app or on a release build.
- L1: the remote app was not looked at. The whole `test:preview` chain was not run: it stops at `browser.mjs`, its first script after `perf-popups.mjs`, as it did before L1 (see the roadmap's Deviations). The cause of the Settings dialog's occasional dropped frame was not found. The host accent in the chat screenshots was applied with the app's own palette function in the fixtures, not through the host settings.
- The owner's report came from a machine with about 88 percent of its memory committed. That state was not reproduced for the baseline, which ran on a quiet machine.
- Whether the lag the owner saw came mostly from the dialog paint, from the reads that wait on `claude`, or from the machine is not known. The baseline shows the first two are real. It does not rank them on his machine.
