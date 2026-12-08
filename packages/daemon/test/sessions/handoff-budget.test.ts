import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Account, Session } from '@puddle/shared';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { LogStore } from '../../src/logs/log-store.js';
import { quoteWindowsArgument } from '../../src/pty/pty-spawn.js';
import { buildHandoffPrompt } from '../../src/sessions/handoff.js';
import { buildConcurrentWorktreeNote } from '../../src/sessions/onboarding.js';
import { initRepo } from '../helpers/git-fixtures.js';

/**
 * The hand-off prompt travels as one command-line argument. Windows caps a
 * command line at 32,767 characters after quoting, so there the prompt is
 * bounded; POSIX keeps the full transcript budget and unbounded git sections.
 */
describe('hand-off prompt budget', () => {
  // One repository and log directory serve every case (their git output is the
  // same each time), and both are removed afterwards.
  let repo: string;
  let logDir: string;
  beforeAll(() => {
    repo = initRepo();
    // An untracked file per line of `git status --short`.
    for (let i = 0; i < 600; i++) writeFileSync(join(repo, `untracked-${i}.txt`), '');
    logDir = mkdtempSync(join(tmpdir(), 'puddle-logs-'));
  });
  afterAll(() => {
    for (const dir of [repo, logDir]) if (dir) rmSync(dir, { recursive: true, force: true });
  });

  function sources(transcript: string) {
    const adapter = {
      displayName: 'Fake',
      exportTranscript: async () => transcript,
    } as unknown as AgentAdapter;
    const session = {
      id: 's',
      agent_session_ref: 'ref',
      base_branch: 'main',
      branch: 'main',
      worktree_path: repo,
    } as unknown as Session;
    const logs = new LogStore(logDir, 1024);
    return { adapter, account: {} as Account, session, logs };
  }

  // Quote-heavy, so quoting grows it, and longer than the transcript budget.
  const transcript = Array.from({ length: 800 }, (_, i) => `turn ${i}: "quoted" \\"x\\"`).join(
    '\n',
  );

  it('keeps the quoted Windows prompt inside the command-line limit', async () => {
    const prompt = await buildHandoffPrompt(sources(transcript), 'win32');
    expect(quoteWindowsArgument(prompt).length).toBeLessThanOrEqual(24_000);
    expect(prompt).toContain('_(earlier turns omitted)_');
    expect(prompt).toContain('turn 799');
    expect(prompt).toMatch(/… \(\d+ more lines omitted\)/);
  });

  it('keeps the briefing and the launch text before it inside the limit together', async () => {
    // A quote-bearing concurrency note of 3,000 characters or more.
    const note = `${'shared worktree '.repeat(200)}"note"`;
    const launchPromptFor = (briefing: string) => buildConcurrentWorktreeNote(note, briefing);
    const prompt = await buildHandoffPrompt({ ...sources(transcript), launchPromptFor }, 'win32');
    expect(quoteWindowsArgument(launchPromptFor(prompt)).length).toBeLessThanOrEqual(24_000);
    expect(prompt).toContain('turn 799');
  });

  it('shortens a transcript shorter than its budget on every pass until the prompt fits', async () => {
    // A short transcript and launch text that overflow the budget by one character:
    // each composition must shorten the transcript, never only lower an unused budget.
    const short = 'x'.repeat(500);
    const fitted = await buildHandoffPrompt(sources(short), 'win32');
    const pad = 'p'.repeat(24_000 - quoteWindowsArgument(fitted).length + 1);
    let compositions = 0;
    const launchPromptFor = (briefing: string) => {
      compositions += 1;
      return pad + briefing;
    };
    const prompt = await buildHandoffPrompt({ ...sources(short), launchPromptFor }, 'win32');
    expect(quoteWindowsArgument(launchPromptFor(prompt)).length).toBeLessThanOrEqual(24_000);
    expect(compositions).toBeLessThan(10);
  });

  it('leaves the POSIX prompt unbounded beyond the transcript budget', async () => {
    const launchPromptFor = () => {
      throw new Error('measured on POSIX');
    };
    const prompt = await buildHandoffPrompt({ ...sources(transcript), launchPromptFor }, 'linux');
    expect(prompt).not.toContain('more lines omitted');
    expect(prompt).toContain('untracked-599.txt');
    expect(prompt.length).toBeGreaterThan(24_000);
  });

  it('composes the POSIX prompt byte for byte as before the Windows budget', async () => {
    // SHA-256 of this prompt from the module before the budget existed (upstream v0.5.11).
    for (const platform of ['linux', 'darwin'] as const) {
      const prompt = await buildHandoffPrompt(sources(transcript), platform);
      expect(createHash('sha256').update(prompt).digest('hex')).toBe(
        'a2a83c7bbbcc874494f3a2c47b9074c79d51c308161b0a1d1272338396a6f12f',
      );
    }
  });
});
