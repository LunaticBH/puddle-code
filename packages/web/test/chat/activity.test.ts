import { describe, expect, it } from 'vitest';
import type { SessionStatus, TranscriptTail } from '@puddle/shared';
import {
  CHAT_ACTIVITY_LIMITS,
  CHAT_ACTIVITY_TEXT,
  activityLineText,
  attentionText,
  chatActivity,
  elapsedText,
  launchWaits,
  limitText,
  nextActivityChange,
  reasonExplained,
  trackLaunch,
  trackPrompt,
  type ChatActivityInput,
  type ChatLaunch,
  type LaunchTrack,
  type PromptTrack,
} from '../../src/features/chat/activity';
import { CHAT_SEND_TEXT } from '../../src/features/chat/composer/send-gate';

/**
 * What the chat says Claude is doing (chat-mode C17, roadmap 3.9). One case
 * per row of the table, checked top to bottom, plus the launch that has not
 * settled, the trust dialog after a move to the other account, an
 * approximate status and the usage limit with "Continue on…".
 */

const NOW = Date.parse('2026-12-07T12:00:00.000Z');

const tail = (fields: Partial<TranscriptTail> = {}): TranscriptTail => ({
  last_kind: 'assistant_text',
  last_at: '2026-12-07T11:59:00.000Z',
  open_tools: [],
  last_error: null,
  ...fields,
});

const base: ChatActivityInput = {
  status: 'waiting_input',
  readOnly: false,
  limitReachedAt: null,
  tail: tail(),
  nativeSync: 'full',
  pendingPrompt: false,
  launch: null,
  guard: 'idle',
  now: NOW,
};

const activity = (fields: Partial<ChatActivityInput>) => chatActivity({ ...base, ...fields });
const unsettled = (ago: number, tailAt: string | null = null): ChatLaunch => ({
  at: NOW - ago,
  settled: false,
  tailAt,
  tailKnown: true,
});
const openTool = (name: string, at: string | null = '2026-12-07T11:59:48.000Z') => ({
  tool_id: `tool-${name}`,
  name,
  at,
});

describe('chatActivity', () => {
  it('waits in the terminal when a launch has not settled after 8 s', () => {
    for (const status of ['starting', 'running', 'waiting_input'] as SessionStatus[]) {
      const result = activity({
        status,
        launch: unsettled(CHAT_ACTIVITY_LIMITS.unsettledMs + 1),
        guard: null,
      });
      expect(result).toMatchObject({ attention: 'waiting', line: null });
    }
    // Within 8 s it is still starting, not waiting.
    const early = activity({ status: 'starting', launch: unsettled(2_000) });
    expect(early.attention).toBeNull();
    expect(early.line).toEqual({ kind: 'starting' });
    // A settled launch is ordinary.
    const settled = activity({
      status: 'starting',
      launch: { at: NOW - 60_000, settled: true, tailAt: null, tailKnown: true },
    });
    expect(settled.attention).toBeNull();
  });

  it('waits in the terminal for a trust dialog after a move to the other account', () => {
    // The resume on account B never reached waiting_input and wrote nothing:
    // the trust dialog is up. The guard cannot place the screen.
    const resumed = activity({
      status: 'starting',
      launch: unsettled(9_000, '2026-12-07T11:59:00.000Z'),
      guard: 'unknown',
      limitReachedAt: null,
    });
    expect(resumed.attention).toBe('waiting');
    // An idle notification turned the status to waiting_input while the
    // dialog stays up: the guard's reading alone still says so.
    const notified = activity({
      status: 'waiting_input',
      launch: { at: NOW - 70_000, settled: true, tailAt: null, tailKnown: true },
      guard: 'unknown',
    });
    expect(notified.attention).toBe('waiting');
  });

  it('lets the guard’s idle composer settle a running launch that wrote nothing', () => {
    // An ordinary resume: the TUI sits at its prompt, fires no hook and writes
    // no record, but the guard reads Claude's idle composer (or a draft in it).
    for (const guard of ['idle', 'draft'] as const) {
      const result = activity({ status: 'running', launch: unsettled(9_000), guard });
      expect(result.attention).toBeNull();
      expect(result.line).toEqual({ kind: 'working' });
      expect(launchWaits({ ...base, status: 'running', launch: unsettled(9_000), guard })).toBe(
        false,
      );
    }
    // An unplaced screen, or no reading yet, still waits.
    for (const guard of ['unknown', null] as const)
      expect(activity({ status: 'running', launch: unsettled(9_000), guard }).attention).toBe(
        'waiting',
      );
    // While starting nothing is drawn yet, so a reading cannot settle it.
    expect(activity({ status: 'starting', launch: unsettled(9_000) }).attention).toBe('waiting');
  });

  it('only takes the guard as a sign when nothing else explains it', () => {
    // Running: the screen keeps changing while Claude works.
    expect(activity({ status: 'running', guard: 'unknown' }).attention).toBeNull();
    // Starting: the TUI is still drawing.
    expect(activity({ status: 'starting', guard: 'unknown' }).attention).toBeNull();
    // An open tool call while waiting is the permission row.
    expect(
      activity({ guard: 'unknown', tail: tail({ open_tools: [openTool('Bash')] }) }).attention,
    ).toBe('permission');
    // A known prompt is the prompt row.
    expect(activity({ guard: 'unknown', pendingPrompt: true }).attention).toBe('prompt');
    // No reading yet, or a draft, is not a sign.
    expect(activity({ guard: null }).attention).toBeNull();
    expect(activity({ guard: 'draft' }).attention).toBeNull();
    // A read-only (headless) chat has no TUI to wait in.
    expect(
      activity({ readOnly: true, guard: 'unknown', launch: unsettled(60_000) }).attention,
    ).toBeNull();
  });

  it('says Starting while the session starts', () => {
    expect(activity({ status: 'starting' }).line).toEqual({ kind: 'starting' });
  });

  it('says Running <name> with the call’s start for an open tool call', () => {
    const result = activity({
      status: 'running',
      tail: tail({ last_kind: 'tool_call', open_tools: [openTool('Read'), openTool('Bash')] }),
    });
    expect(result.line).toEqual({ kind: 'tool', name: 'Bash', since: '2026-12-07T11:59:48.000Z' });
    expect(activityLineText(result.line!, NOW)).toBe('Running Bash, 12 s');
    expect(activityLineText({ kind: 'tool', name: 'mcp__docs__search', since: null }, NOW)).toBe(
      'Running search on docs',
    );
  });

  it('says Thinking after a user message, a result or thinking', () => {
    for (const last_kind of ['user_message', 'tool_result', 'thinking'] as const)
      expect(activity({ status: 'running', tail: tail({ last_kind }) }).line).toEqual({
        kind: 'thinking',
      });
    expect(activity({ status: 'running', tail: null }).line).toEqual({ kind: 'thinking' });
    // Claude writing its reply is still at work.
    expect(activity({ status: 'running' }).line).toEqual({ kind: 'working' });
    expect(activityLineText({ kind: 'thinking' }, NOW)).toBe(CHAT_ACTIVITY_TEXT.thinking);
  });

  it('defers to the prompt when a prompt is known', () => {
    const result = activity({
      pendingPrompt: true,
      tail: tail({ open_tools: [openTool('Bash')] }),
    });
    expect(result).toMatchObject({ attention: 'prompt', line: null });
    // C25: the prompt hook reports the dialog before the status turns
    // `waiting_input` (about six seconds, docs), so a known prompt wins over
    // the running line. Starting still says Starting.
    const running = activity({
      status: 'running',
      pendingPrompt: true,
      tail: tail({ last_kind: 'tool_call', open_tools: [openTool('Bash')] }),
    });
    expect(running).toMatchObject({ attention: 'prompt', line: null });
    expect(activity({ status: 'starting', pendingPrompt: true })).toMatchObject({
      attention: null,
      line: { kind: 'starting' },
    });
  });

  it('shows the running line once Claude runs again after waiting on the prompt', () => {
    // C25 review: the owner keeps a prompt answered in the terminal open
    // until the call's close, so it no longer holds Claude once the status
    // went `waiting_input` and back to `running`.
    const running = activity({
      status: 'running',
      pendingPrompt: true,
      promptWaited: true,
      tail: tail({ last_kind: 'tool_call', open_tools: [openTool('Bash')] }),
    });
    expect(running).toMatchObject({ attention: null, line: { kind: 'tool', name: 'Bash' } });
    // While Claude waits the prompt still shows.
    expect(activity({ pendingPrompt: true, promptWaited: true })).toMatchObject({
      attention: 'prompt',
    });
  });

  it('waits in the terminal for a probable permission without a known prompt', () => {
    const result = activity({ tail: tail({ open_tools: [openTool('Bash')] }) });
    expect(result).toMatchObject({ attention: 'permission', line: null });
    expect(attentionText('permission')).toBe(
      'Claude is waiting in the terminal, probably for a permission.',
    );
  });

  it('says nothing when Claude has answered', () => {
    expect(activity({})).toEqual({ line: null, attention: null, limit: null, approximate: false });
  });

  it('shows a usage limit from the session or the tail', () => {
    const fromSession = activity({ limitReachedAt: '2026-12-07T11:00:00.000Z' });
    expect(fromSession.limit).toEqual({ resetsAt: null });
    const fromTail = activity({
      tail: tail({
        last_kind: 'error',
        last_error: {
          error: 'rate_limit',
          resets_at: '2026-12-07T15:30:00.000Z',
          at: '2026-12-07T11:59:30.000Z',
        },
      }),
    });
    expect(fromTail.limit).toEqual({ resetsAt: '2026-12-07T15:30:00.000Z' });
    // Beside any other row, and while stopped.
    expect(
      activity({ status: 'exited', limitReachedAt: '2026-12-07T11:00:00.000Z' }),
    ).toMatchObject({ line: { kind: 'stopped' }, limit: { resetsAt: null } });
    // Other errors are not limits.
    expect(
      activity({
        tail: tail({ last_error: { error: 'server_error', resets_at: null, at: null } }),
      }).limit,
    ).toBeNull();
  });

  it('drops a tail limit that has reset or that came before the latest launch', () => {
    const error = (resets_at: string | null, at: string) =>
      tail({ last_kind: 'error', last_error: { error: 'rate_limit', resets_at, at } });
    // Reset already.
    expect(
      activity({ tail: error('2026-12-07T11:30:00.000Z', '2026-12-07T10:00:00.000Z') }).limit,
    ).toBeNull();
    // Moved to the other account since: the session's own limit is gone and
    // the error is older than the launch.
    expect(
      activity({
        tail: error(null, '2026-12-07T11:59:30.000Z'),
        launch: {
          at: NOW - 5_000,
          settled: false,
          tailAt: '2026-12-07T11:59:30.000Z',
          tailKnown: true,
        },
      }).limit,
    ).toBeNull();
    // The session's own limit still uses the tail's reset time.
    expect(
      activity({
        limitReachedAt: '2026-12-07T11:59:30.000Z',
        tail: error('2026-12-07T15:00:00.000Z', '2026-12-07T11:59:30.000Z'),
      }).limit,
    ).toEqual({ resetsAt: '2026-12-07T15:00:00.000Z' });
  });

  it('names the model a limit was for while the tail holds that limit (fork 81, K19)', () => {
    const error = (limit_model?: string) =>
      tail({
        last_kind: 'error',
        last_error: {
          error: 'rate_limit',
          resets_at: null,
          at: '2026-12-07T11:59:30.000Z',
          ...(limit_model ? { limit_model } : {}),
        },
      });
    expect(activity({ tail: error('Fable') }).limit).toEqual({ resetsAt: null, model: 'Fable' });
    expect(activity({ tail: error() }).limit).toEqual({ resetsAt: null });
    expect(
      activity({ limitReachedAt: '2026-12-07T11:59:30.000Z', tail: error('Fable') }).limit,
    ).toEqual({ resetsAt: null, model: 'Fable', ownAccount: true });
    // A tail limit from before the latest launch belongs to the account it left.
    expect(
      activity({
        limitReachedAt: '2026-12-07T11:59:50.000Z',
        tail: error('Fable'),
        launch: {
          at: NOW - 5_000,
          settled: true,
          tailAt: '2026-12-07T11:59:30.000Z',
          tailKnown: true,
        },
      }).limit,
    ).toEqual({ resetsAt: null });
    // While the switch runs it still says which limit.
    expect(activity({ switching: true, tail: error('Fable') }).limit).toEqual({
      resetsAt: null,
      model: 'Fable',
      moving: 'limit',
    });
  });

  it('names the account only for a limit known to be its own (K19 review)', () => {
    const error = tail({
      last_kind: 'error',
      last_error: {
        error: 'rate_limit',
        resets_at: null,
        at: '2026-12-07T11:59:30.000Z',
        limit_model: 'Fable',
      },
    });
    const text = (fields: Partial<ChatActivityInput>) =>
      limitText(activity({ tail: error, ...fields }).limit!, NOW, 'UTC', 'a');
    // b's limit while the switch to a runs: the session already names a.
    expect(text({ switching: true })).toBe(
      'Fable limit reached. The chat is moving to another account.',
    );
    expect(text({ switching: true, limitReachedAt: '2026-12-07T11:59:35.000Z' })).toBe(
      'Fable limit reached. The chat is moving to another account.',
    );
    // Reopened after a switch from b to a, before a wrote anything: no launch
    // was seen, so b's error may still be the newest.
    expect(text({})).toBe('Fable limit reached.');
    // A launch that began without a tail proves nothing about the first one.
    const blind = { at: NOW - 60_000, settled: true, tailAt: null, tailKnown: false };
    expect(text({ launch: blind })).toBe('Fable limit reached.');
    // The owner's own limit is the current account's.
    expect(text({ limitReachedAt: '2026-12-07T11:59:35.000Z' })).toBe('Fable limit reached on a.');
    // So is an error written after the latest launch the pane saw.
    const seen = (tailAt: string | null) => ({
      at: NOW - 60_000,
      settled: true,
      tailAt,
      tailKnown: true,
    });
    expect(text({ launch: seen('2026-12-07T11:58:00.000Z') })).toBe('Fable limit reached on a.');
    expect(text({ launch: seen(null) })).toBe('Fable limit reached on a.');
  });

  it('says Not running when stopped', () => {
    expect(activity({ status: 'exited' }).line).toEqual({ kind: 'stopped' });
    expect(activity({ status: 'interrupted' }).line).toEqual({ kind: 'stopped' });
    expect(activityLineText({ kind: 'stopped' }, NOW)).toBe(CHAT_ACTIVITY_TEXT.stopped);
  });

  it('shows nothing for an archived session', () => {
    expect(activity({ status: 'archived', limitReachedAt: '2026-12-07T11:00:00.000Z' })).toEqual({
      line: null,
      attention: null,
      limit: null,
      approximate: false,
    });
  });

  it('marks the line approximate with native_sync fallback', () => {
    expect(activity({ status: 'running', nativeSync: 'fallback' }).approximate).toBe(true);
    expect(activity({ status: 'running', nativeSync: 'full' }).approximate).toBe(false);
    expect(activity({ status: 'running', nativeSync: undefined }).approximate).toBe(false);
    // Nothing to qualify when there is no line.
    expect(activity({ nativeSync: 'fallback' }).approximate).toBe(false);
  });
});

describe('trackLaunch', () => {
  const first: LaunchTrack = { status: null, launch: null };

  it('starts a launch when the agent turns live again or starts', () => {
    const exited = trackLaunch(first, 'exited', 'a', NOW);
    expect(exited.launch).toBeNull();
    const starting = trackLaunch(exited, 'starting', 'a', NOW + 1);
    expect(starting.launch).toEqual({
      at: NOW + 1,
      settled: false,
      tailAt: 'a',
      tailKnown: true,
    });
    // Straight back to waiting_input counts as settled.
    expect(trackLaunch(exited, 'waiting_input', 'a', NOW + 1).launch).toEqual({
      at: NOW + 1,
      settled: true,
      tailAt: 'a',
      tailKnown: true,
    });
    // A restart without an exit in between.
    const live = trackLaunch(first, 'waiting_input', 'a', NOW);
    expect(trackLaunch(live, 'starting', 'a', NOW + 2).launch?.at).toBe(NOW + 2);
  });

  it('treats a first sight of starting as a launch and anything else as settled', () => {
    expect(trackLaunch(first, 'starting', null, NOW).launch).toEqual({
      at: NOW,
      settled: false,
      tailAt: null,
      tailKnown: true,
    });
    expect(trackLaunch(first, 'running', null, NOW).launch).toBeNull();
  });

  it('settles on the first waiting_input or a new transcript record', () => {
    const launched = trackLaunch(trackLaunch(first, 'exited', 'a', NOW), 'starting', 'a', NOW);
    expect(trackLaunch(launched, 'starting', 'a', NOW + 9_000).launch?.settled).toBe(false);
    expect(trackLaunch(launched, 'running', 'a', NOW + 1).launch?.settled).toBe(false);
    expect(trackLaunch(launched, 'starting', 'b', NOW + 1).launch?.settled).toBe(true);
    expect(trackLaunch(launched, 'waiting_input', 'a', NOW + 1).launch?.settled).toBe(true);
    // A first record after an empty transcript settles too.
    const empty = trackLaunch(first, 'starting', null, NOW);
    expect(trackLaunch(empty, 'starting', 'c', NOW + 1).launch?.settled).toBe(true);
    // Settled stays settled, and keeps its moment.
    const settled = trackLaunch(launched, 'waiting_input', 'a', NOW + 1);
    expect(trackLaunch(settled, 'running', 'a', NOW + 2).launch).toEqual({
      at: NOW,
      settled: true,
      tailAt: 'a',
      tailKnown: true,
    });
  });

  it('takes the first loaded tail as the baseline when the launch began before it', () => {
    // The pane opened, or its store reloaded, while starting: no tail yet.
    const unknown = trackLaunch(first, 'starting', undefined, NOW);
    expect(unknown.launch).toEqual({ at: NOW, settled: false, tailAt: null, tailKnown: false });
    // Still unknown: nothing changes.
    expect(trackLaunch(unknown, 'running', undefined, NOW + 1).launch).toBe(unknown.launch);
    // The first tail carries the old newest record: the baseline, not a new record.
    const loaded = trackLaunch(unknown, 'starting', 'old', NOW + 2);
    expect(loaded.launch).toEqual({ at: NOW, settled: false, tailAt: 'old', tailKnown: true });
    // A record after it settles the launch.
    expect(trackLaunch(loaded, 'running', 'new', NOW + 3).launch?.settled).toBe(true);
    // An empty transcript loaded first is a baseline too.
    const empty = trackLaunch(unknown, 'starting', null, NOW + 2);
    expect(empty.launch).toMatchObject({ settled: false, tailKnown: true, tailAt: null });
    expect(trackLaunch(empty, 'starting', 'c', NOW + 3).launch?.settled).toBe(true);
    // waiting_input still settles while the tail is unknown.
    expect(trackLaunch(unknown, 'waiting_input', undefined, NOW + 1).launch?.settled).toBe(true);
    // A launch beginning straight into waiting_input is settled whatever the tail.
    const exited = trackLaunch(first, 'exited', undefined, NOW);
    expect(trackLaunch(exited, 'waiting_input', undefined, NOW + 1).launch?.settled).toBe(true);
  });
});

describe('trackPrompt', () => {
  const none: PromptTrack = { id: null, waited: false };
  const permission = (id: string) => ({ id, kind: 'permission' as const });

  it('marks a prompt waited once the status reaches waiting_input while it is open', () => {
    let track = trackPrompt(none, permission('p1'), 'running');
    expect(track).toEqual({ id: 'p1', waited: false });
    track = trackPrompt(track, permission('p1'), 'waiting_input');
    expect(track).toEqual({ id: 'p1', waited: true });
    // Running again keeps it waited: the dialog was answered.
    track = trackPrompt(track, permission('p1'), 'running');
    expect(track).toEqual({ id: 'p1', waited: true });
    // A first sight while waiting is waited at once.
    expect(trackPrompt(none, permission('p2'), 'waiting_input').waited).toBe(true);
  });

  it('starts again for a new permission, keeps it for the notice that replaces one', () => {
    const waited: PromptTrack = { id: 'p1', waited: true };
    expect(trackPrompt(waited, permission('p2'), 'running')).toEqual({ id: 'p2', waited: false });
    // C24 review: the owner's notice for an answered call keeps its history.
    expect(trackPrompt(waited, { id: 'n1', kind: 'notice' }, 'running')).toEqual({
      id: 'n1',
      waited: true,
      replaced: 'p1',
    });
    // No prompt open forgets it.
    expect(trackPrompt(waited, null, 'running')).toEqual(none);
    // Nothing changed: the same object, so a render settles at once.
    expect(trackPrompt(waited, permission('p1'), 'running')).toBe(waited);
  });

  it('keeps its history while the prompts are unknown (batch 8 re-check)', () => {
    const waited: PromptTrack = { id: 'p1', waited: true };
    // A lost connection or an unknown pass says nothing about the prompt.
    expect(trackPrompt(waited, undefined, 'running')).toBe(waited);
    // The same prompt back after the unknown spell is still answered.
    let track = trackPrompt(waited, undefined, 'running');
    track = trackPrompt(track, permission('p1'), 'running');
    expect(track).toEqual({ id: 'p1', waited: true });
    // An explicit null still resets.
    expect(trackPrompt(trackPrompt(waited, undefined, 'running'), null, 'running')).toEqual(none);
  });

  it("counts the notice that replaces this pane's sent answer as waited (batch 8 re-check)", () => {
    const notice = { id: 'n1', kind: 'notice' as const };
    const opened = trackPrompt(none, permission('p1'), 'running');
    expect(opened.waited).toBe(false);
    // The sent reply came first, then the owner's notice.
    const answered = trackPrompt(opened, notice, 'running', 'p1');
    expect(answered).toEqual({ id: 'n1', waited: true, replaced: 'p1' });
    expect(
      activity({
        status: 'running',
        pendingPrompt: true,
        promptWaited: answered.waited,
        tail: tail({ open_tools: [openTool('Bash')] }),
      }),
    ).toMatchObject({
      attention: null,
      line: { kind: 'tool', name: 'Bash', since: '2026-12-07T11:59:48.000Z' },
    });
    // The notice came first, then the sent reply.
    const early = trackPrompt(opened, notice, 'running');
    expect(early).toEqual({ id: 'n1', waited: false, replaced: 'p1' });
    expect(trackPrompt(early, notice, 'running', 'p1')).toEqual({
      id: 'n1',
      waited: true,
      replaced: 'p1',
    });
    // A notice from any other source fails closed.
    expect(trackPrompt(early, notice, 'running').waited).toBe(false);
    expect(trackPrompt(early, notice, 'running', 'p9').waited).toBe(false);
    expect(trackPrompt(opened, notice, 'running', 'p9').waited).toBe(false);
    // A sent answer to a permission never marks another permission waited.
    expect(trackPrompt(opened, permission('p2'), 'running', 'p1').waited).toBe(false);
  });
});

describe('the wording', () => {
  it('counts elapsed time plainly', () => {
    expect(elapsedText(0)).toBe('0 s');
    expect(elapsedText(59_400)).toBe('59 s');
    expect(elapsedText(61_000)).toBe('1 min');
    expect(elapsedText(3_725_000)).toBe('1 h 2 min');
    // A host clock ahead of the browser never reads as negative.
    expect(elapsedText(-4_000)).toBe('0 s');
  });

  it('names the reset time when known', () => {
    const at = (iso: string) => limitText({ resetsAt: iso }, NOW, 'UTC');
    expect(at('2026-12-07T15:30:00.000Z')).toBe('Usage limit reached. It resets at 15:30.');
    expect(at('2026-12-08T09:05:00.000Z')).toBe(
      'Usage limit reached. It resets on 8 Dec at 09:05.',
    );
    expect(limitText({ resetsAt: null }, NOW, 'UTC')).toBe('Usage limit reached.');
    expect(limitText({ resetsAt: 'not a time' }, NOW, 'UTC')).toBe('Usage limit reached.');
  });

  it('names the model and the account of a limit when the model is known (K19)', () => {
    const fable = { resetsAt: null, model: 'Fable', ownAccount: true } as const;
    expect(limitText(fable, NOW, 'UTC', 'b')).toBe('Fable limit reached on b.');
    expect(limitText(fable, NOW, 'UTC')).toBe('Fable limit reached.');
    expect(limitText({ ...fable, resetsAt: '2026-12-07T15:30:00.000Z' }, NOW, 'UTC', 'b')).toBe(
      'Fable limit reached on b. It resets at 15:30.',
    );
    // While the switch runs the session may already name its target (K19 review).
    expect(limitText({ ...fable, moving: 'limit' }, NOW, 'UTC', 'b')).toBe(
      'Fable limit reached. The chat is moving to another account.',
    );
    // A limit not known to be the current account's names none (K19 review).
    expect(limitText({ resetsAt: null, model: 'Fable' }, NOW, 'UTC', 'b')).toBe(
      'Fable limit reached.',
    );
    expect(limitText({ ...fable, refused: 'It already moved twice.' }, NOW, 'UTC', 'b')).toBe(
      'Fable limit reached on b. Puddle did not move the chat to another account. It already moved twice.',
    );
    // Without a model the wording is the account-wide one, as before.
    expect(limitText({ resetsAt: null }, NOW, 'UTC', 'b')).toBe('Usage limit reached.');
  });

  it('hides a send reason the activity already gives', () => {
    const waiting = activity({ status: 'starting', launch: unsettled(9_000) });
    for (const text of [
      CHAT_SEND_TEXT.starting,
      CHAT_SEND_TEXT.unknown,
      CHAT_SEND_TEXT.permission,
      CHAT_SEND_TEXT.prompt,
      CHAT_SEND_TEXT.waiting,
    ])
      expect(reasonExplained(text, waiting)).toBe(true);
    expect(reasonExplained(CHAT_SEND_TEXT.reconnecting, waiting)).toBe(false);
    expect(reasonExplained(CHAT_SEND_TEXT.draft, waiting)).toBe(false);
    expect(reasonExplained(CHAT_SEND_TEXT.starting, activity({ status: 'starting' }))).toBe(true);
    expect(reasonExplained(CHAT_SEND_TEXT.stopped, activity({ status: 'exited' }))).toBe(true);
    const permission = activity({ tail: tail({ open_tools: [openTool('Bash')] }) });
    expect(reasonExplained(CHAT_SEND_TEXT.permission, permission)).toBe(true);
    // While Claude runs, the guard's own reason still shows.
    expect(reasonExplained(CHAT_SEND_TEXT.unknown, activity({ status: 'running' }))).toBe(false);
  });
});

describe('nextActivityChange', () => {
  it('wakes once the unsettled launch reaches 8 s, every second for a running tool, else never', () => {
    expect(nextActivityChange({ ...base, status: 'starting', launch: unsettled(3_000) })).toBe(
      CHAT_ACTIVITY_LIMITS.unsettledMs - 3_000,
    );
    expect(
      nextActivityChange({
        ...base,
        status: 'running',
        tail: tail({ open_tools: [openTool('Bash')] }),
      }),
    ).toBe(1_000);
    expect(nextActivityChange(base)).toBeNull();
    expect(
      nextActivityChange({ ...base, status: 'starting', launch: unsettled(9_000) }),
    ).toBeNull();
    // A tail limit that resets later wakes at its reset.
    expect(
      nextActivityChange({
        ...base,
        tail: tail({
          last_error: {
            error: 'rate_limit',
            resets_at: new Date(NOW + 60_000).toISOString(),
            at: null,
          },
        }),
      }),
    ).toBe(60_000);
  });

  it('never waits longer than a browser timer can hold', () => {
    // A reset 60 days away is past 2^31 - 1 ms, which browsers fire at once.
    const far = nextActivityChange({
      ...base,
      tail: tail({
        last_error: {
          error: 'rate_limit',
          resets_at: new Date(NOW + 60 * 24 * 3_600_000).toISOString(),
          at: null,
        },
      }),
    });
    expect(far).toBe(CHAT_ACTIVITY_LIMITS.longestWaitMs);
    expect(CHAT_ACTIVITY_LIMITS.longestWaitMs).toBeLessThanOrEqual(2 ** 31 - 1);
  });
});
