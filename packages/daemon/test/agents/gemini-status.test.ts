import { afterEach, describe, expect, it, vi } from 'vitest';
import { geminiCli } from '../../src/agents/gemini-cli/index.js';
import { StatusDetector } from '../../src/pty/status-detector.js';

// Screen text as Gemini CLI 0.73.0 draws it, from the bundle's strings
// (interactiveCli-4RVOVUZV.js): the LoadingIndicator's
// `(esc to cancel, ${elapsed < 60 ? `${n}s` : formatDuration})`, shown only while
// the model responds, its "Waiting for user confirmation..." tip, and the
// composer's placeholders. The composer stays visible while Gemini responds and
// while it waits for a confirmation, so its placeholder alone proves nothing.
const COMPOSER = [
  '╭──────────────────────────────────────────────────────────────╮',
  '│ >   Type your message or @path/to/file                       │',
  '╰──────────────────────────────────────────────────────────────╯',
  ' ~/src/project (main)        no sandbox        gemini-3-pro',
].join('\n');
const screen = (above: string, composer = COMPOSER) =>
  ['', '✦ Earlier reply text.', '', above, '', composer].join('\n');

afterEach(() => {
  vi.useRealTimers();
});

function detect(read: () => string) {
  vi.useFakeTimers();
  const statuses: string[] = [];
  const busy: number[] = [];
  const detector = new StatusDetector(
    geminiCli.statusPatterns,
    { onStatus: (status) => statuses.push(status), onBusy: () => busy.push(1) },
    2000,
    () => Promise.resolve(read()),
  );
  return { detector, statuses, busy };
}

describe('gemini-cli status, 0.73.0', () => {
  it('reads a turn as running while the composer is still drawn below it', async () => {
    for (const timer of ['4s', '59s', '1m 5s', '2m', '1h 2m 3s']) {
      const { detector, statuses, busy } = detect(() =>
        screen(`⠋ Reading the code (esc to cancel, ${timer})`),
      );
      detector.feed('frame');
      await vi.advanceTimersByTimeAsync(2100);
      expect(statuses).toEqual(['running']);
      expect(busy.length).toBeGreaterThan(0);
      detector.dispose();
      vi.useRealTimers();
    }
  });

  it('reads the confirmation prompt as waiting for the user, never as busy', async () => {
    const { detector, statuses, busy } = detect(() =>
      screen(
        [
          '╭─ Shell  rm -rf build ──────────────────────────────────────╮',
          '│ Allow execution of: rm?                                     │',
          '│ ● 1. Allow once                                             │',
          '╰─────────────────────────────────────────────────────────────╯',
          '⠏ Waiting for user confirmation...',
        ].join('\n'),
      ),
    );
    detector.feed('frame');
    await vi.advanceTimersByTimeAsync(2100);
    expect(statuses).toEqual(['running', 'waiting_input']);
    expect(busy).toEqual([]);
    detector.dispose();
  });

  it('reads every 0.73.0 composer placeholder as waiting once the turn has ended', async () => {
    for (const placeholder of [
      '  Type your message or @path/to/file',
      '  Type your shell command',
      "  Press 'Esc' for NORMAL mode.",
      "  Press 'i' for INSERT mode.",
    ]) {
      const { detector, statuses } = detect(() =>
        screen('', COMPOSER.replace('  Type your message or @path/to/file', placeholder)),
      );
      detector.feed('frame');
      await vi.advanceTimersByTimeAsync(2100);
      expect(statuses).toEqual(['running', 'waiting_input']);
      detector.dispose();
      vi.useRealTimers();
    }
  });

  // K22 review: the trust and auth dialogs replace the composer, so a session
  // that opens on one would otherwise read as working until the user answered.
  // Titles from interactiveCli-4RVOVUZV.js:5938, :15481 and :15666.
  it('reads the trust, auth and API key dialogs as waiting for the user', async () => {
    for (const dialog of [
      [
        '╭──────────────────────────────────────────────────────────────╮',
        '│ Do you trust the files in this folder?                       │',
        '│ ● 1. Trust folder (project)                                  │',
        '│   2. Trust parent folder (src)                               │',
        "│   3. Don't trust                                             │",
        '╰──────────────────────────────────────────────────────────────╯',
      ],
      [
        '╭──────────────────────────────────────────────────────────────╮',
        '│ Get started                                                  │',
        '│ How would you like to authenticate for this project?         │',
        '│ ● 1. Sign in with Google                                     │',
        '│   2. Use Gemini API Key                                      │',
        '│   3. Vertex AI                                               │',
        '╰──────────────────────────────────────────────────────────────╯',
      ],
      [
        '╭──────────────────────────────────────────────────────────────╮',
        '│ Enter Gemini API Key                                         │',
        '│ >                                                            │',
        '╰──────────────────────────────────────────────────────────────╯',
      ],
    ]) {
      const { detector, statuses, busy } = detect(() =>
        ['', ' Gemini CLI v0.73.0', '', ...dialog, ''].join('\n'),
      );
      detector.feed('frame');
      await vi.advanceTimersByTimeAsync(2100);
      expect(statuses, dialog[1]).toEqual(['running', 'waiting_input']);
      expect(busy).toEqual([]);
      detector.dispose();
      vi.useRealTimers();
    }
    const { waitingInput } = geminiCli.statusPatterns;
    expect(waitingInput.some((re) => re.test('Do you trust the files in this folder?'))).toBe(true);
    expect(
      waitingInput.some((re) => re.test('How would you like to authenticate for this project?')),
    ).toBe(true);
  });

  it('never counts the busy text as waiting in the output stream', () => {
    vi.useFakeTimers();
    const statuses: string[] = [];
    const detector = new StatusDetector(
      geminiCli.statusPatterns,
      { onStatus: (status) => statuses.push(status) },
      2000,
    );
    detector.feed('⠋ Thinking... (esc to cancel, 3s)');
    vi.advanceTimersByTime(2100);
    expect(statuses).toEqual(['running']);
    detector.feed('>   Type your message or @path/to/file');
    vi.advanceTimersByTime(2100);
    expect(statuses).toEqual(['running', 'waiting_input']);
    detector.feed('⠙ Thinking... (esc to cancel, 4s)');
    vi.advanceTimersByTime(2100);
    expect(statuses).toEqual(['running', 'waiting_input', 'running']);
    detector.dispose();
    const { waitingInput, busy } = geminiCli.statusPatterns;
    expect(waitingInput.some((re) => re.test('(esc to cancel, 4s)'))).toBe(false);
    expect(busy?.some((re) => re.test('Waiting for user confirmation...'))).toBe(false);
  });
});
