import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { runtimePromptSchema, type AgentPromptSignal } from '@puddle/shared';
import { PROMPT_SCREEN_SETTLE_MS, RuntimePromptState } from '../../../src/runtime/state/prompt.js';

const ref = randomUUID();
const open = (fields: Partial<AgentPromptSignal> = {}): AgentPromptSignal => ({
  nonce: 'n'.repeat(32),
  event: 'prompt_open',
  agent_session_ref: ref,
  tool_name: 'Bash',
  input_sha256: 'a'.repeat(64),
  input_bytes: 42,
  preview_tool: 'Bash',
  preview_command: 'rm -rf build',
  fingerprint: 'rm -rf build',
  ...fields,
});
const close = (fields: Partial<AgentPromptSignal> = {}): AgentPromptSignal => ({
  nonce: 'n'.repeat(32),
  event: 'prompt_close',
  agent_session_ref: ref,
  tool_name: 'Bash',
  input_sha256: 'a'.repeat(64),
  reason: 'done',
  ...fields,
});
const notice: AgentPromptSignal = {
  nonce: 'n'.repeat(32),
  event: 'prompt_notice',
  agent_session_ref: ref,
};

describe('runtime prompt state', () => {
  it('opens one prompt with a fresh id and keeps its fingerprint and preview', () => {
    const changes: unknown[] = [];
    const prompts = new RuntimePromptState((prompt) => changes.push(prompt));
    expect(prompts.get()).toBeNull();
    const segment = randomUUID();
    prompts.signal(segment, open());
    const first = prompts.get();
    expect(first).toEqual({
      id: expect.any(String),
      segment_id: segment,
      opened_at: expect.any(String),
      kind: 'permission',
      tool_name: 'Bash',
      input_sha256: 'a'.repeat(64),
      input_bytes: 42,
      preview: { tool: 'Bash', command: 'rm -rf build' },
      fingerprint: 'rm -rf build',
    });
    // The state carries exactly what the runtime protocol admits.
    expect(runtimePromptSchema.parse(first)).toEqual(first);
    expect(first!.id).not.toBe(segment);
    expect(Date.parse(first!.opened_at)).not.toBeNaN();
    expect(changes).toEqual([first]);
    // Neither the nonce nor the session ref is kept.
    expect(JSON.stringify(first)).not.toContain('nnnn');
    expect(JSON.stringify(first)).not.toContain(ref);
  });

  it('holds a second open as a notice that keeps only its call', () => {
    const changes: unknown[] = [];
    const prompts = new RuntimePromptState((prompt) => changes.push(prompt));
    const segment = randomUUID();
    prompts.signal(segment, open());
    const first = prompts.get()!;
    // With one prompt open, the dialog on screen may belong to either call, so
    // the second one can never be answered from the chat.
    const write = open({
      tool_name: 'Write',
      input_sha256: 'b'.repeat(64),
      input_bytes: 7,
      preview_tool: 'Write',
      preview_command: undefined,
      preview_paths: 'src/a.ts',
      preview_bytes: '12',
      fingerprint: 'src/a.ts',
    });
    prompts.signal(segment, write);
    const second = prompts.get()!;
    expect(second).toEqual({
      id: expect.any(String),
      segment_id: segment,
      opened_at: expect.any(String),
      kind: 'notice',
      tool_name: 'Write',
      input_sha256: 'b'.repeat(64),
      input_bytes: 7,
      preview: {},
    });
    expect(runtimePromptSchema.parse(second)).toEqual(second);
    expect(second.id).not.toBe(first.id);
    // An identical open is no different: it is still not provably the dialog.
    prompts.signal(segment, open());
    const third = prompts.get()!;
    expect(third).toMatchObject({
      kind: 'notice',
      tool_name: 'Bash',
      input_sha256: 'a'.repeat(64),
    });
    expect(third).not.toHaveProperty('fingerprint');
    expect(third.id).not.toBe(second.id);
    expect(changes).toEqual([first, second, third]);
    // No close ends it: other dialogs of the overlapping opens may still be
    // queued. Only a turn boundary does, and only then is an open answerable.
    prompts.signal(segment, close({ tool_name: 'Write', input_sha256: 'b'.repeat(64) }));
    prompts.signal(segment, close());
    expect(prompts.get()).toEqual(third);
    prompts.clear();
    prompts.signal(segment, write);
    expect(prompts.get()).toMatchObject({
      kind: 'permission',
      preview: { tool: 'Write', paths: 'src/a.ts', bytes: '12' },
      fingerprint: 'src/a.ts',
    });
  });

  it('holds an open as a notice while an answered prompt is still held', () => {
    const prompts = new RuntimePromptState(() => {});
    const segment = randomUUID();
    prompts.signal(segment, open());
    prompts.answered(prompts.get()!.id);
    prompts.signal(segment, open({ input_sha256: 'b'.repeat(64) }));
    expect(prompts.get()).toMatchObject({
      kind: 'notice',
      tool_name: 'Bash',
      input_sha256: 'b'.repeat(64),
      preview: {},
    });
    expect(prompts.get()).not.toHaveProperty('fingerprint');
  });

  it('never makes a subagent request answerable, and only a turn boundary ends it', () => {
    const changes: unknown[] = [];
    const prompts = new RuntimePromptState((prompt) => changes.push(prompt));
    const segment = randomUUID();
    const sub = { subagent: true, input_sha256: 'd'.repeat(64) } as const;
    // Nothing open: the subagent's dialog still becomes a notice only.
    prompts.signal(segment, open(sub));
    const held = prompts.get()!;
    expect(held).toEqual({
      id: expect.any(String),
      segment_id: segment,
      opened_at: expect.any(String),
      kind: 'notice',
      tool_name: 'Bash',
      input_sha256: 'd'.repeat(64),
      input_bytes: 42,
      preview: {},
    });
    // Another subagent may have a call with the same input, so no close ends it.
    prompts.signal(segment, close({ subagent: true, input_sha256: 'd'.repeat(64) }));
    expect(prompts.get()).toEqual(held);
    prompts.clear();
    // An open permission prompt is retired by a subagent's open.
    prompts.signal(segment, open());
    const main = prompts.get()!;
    expect(main.kind).toBe('permission');
    prompts.signal(segment, open(sub));
    expect(prompts.get()).toMatchObject({ kind: 'notice', input_sha256: 'd'.repeat(64) });
    expect(prompts.get()!.id).not.toBe(main.id);
    expect(changes).toHaveLength(4);
  });

  it('clears on a close for the same call and keeps it on any other close', () => {
    const changes: unknown[] = [];
    const prompts = new RuntimePromptState((prompt) => changes.push(prompt));
    prompts.signal(randomUUID(), open());
    const held = prompts.get();
    prompts.signal(randomUUID(), close({ input_sha256: 'c'.repeat(64) }));
    prompts.signal(randomUUID(), close({ tool_name: 'Read' }));
    prompts.signal(randomUUID(), close({ input_sha256: undefined }));
    prompts.signal(randomUUID(), close({ tool_name: undefined }));
    expect(prompts.get()).toEqual(held);
    expect(changes).toHaveLength(1);
    prompts.signal(randomUUID(), close());
    expect(prompts.get()).toBeNull();
    for (const reason of ['done', 'failed', 'denied'] as const) {
      prompts.signal(randomUUID(), open());
      prompts.signal(randomUUID(), close({ reason }));
      expect(prompts.get()).toBeNull();
    }
    expect(changes.at(-1)).toBeNull();
  });

  it('opens a notice only when no prompt is open, and a close never matches a notice', () => {
    const changes: unknown[] = [];
    const prompts = new RuntimePromptState((prompt) => changes.push(prompt));
    const segment = randomUUID();
    prompts.signal(segment, notice);
    const generic = prompts.get();
    expect(generic).toEqual({
      id: expect.any(String),
      segment_id: segment,
      opened_at: expect.any(String),
      kind: 'notice',
      preview: {},
    });
    expect(runtimePromptSchema.parse(generic)).toEqual(generic);
    // A second notice is the same dialog, not a new one.
    prompts.signal(segment, notice);
    expect(prompts.get()).toEqual(generic);
    // A close names a call the notice does not know, so it cannot match.
    prompts.signal(segment, close());
    expect(prompts.get()).toEqual(generic);
    // A described open while the notice is held names its call, but the
    // dialog the notice stood for may still be up, so it is a notice too.
    prompts.signal(segment, open());
    const described = prompts.get()!;
    expect(described).toMatchObject({ kind: 'notice', tool_name: 'Bash', preview: {} });
    expect(described).not.toHaveProperty('fingerprint');
    prompts.signal(segment, notice);
    expect(prompts.get()).toEqual(described);
    expect(changes).toEqual([generic, described]);
  });

  it('ends a prompt whose dialog is not on screen only once it had time to appear', () => {
    const changes: unknown[] = [];
    const prompts = new RuntimePromptState((prompt) => changes.push(prompt));
    prompts.signal(randomUUID(), open());
    const held = prompts.get()!;
    const opened = Date.parse(held.opened_at);
    // Too soon: the hook runs before Claude draws the dialog.
    prompts.stale(held.id, false, opened + PROMPT_SCREEN_SETTLE_MS - 1);
    expect(prompts.get()).toEqual(held);
    // Another id changes nothing.
    prompts.stale(randomUUID(), false, opened + PROMPT_SCREEN_SETTLE_MS);
    expect(prompts.get()).toEqual(held);
    prompts.stale(held.id, false, opened + PROMPT_SCREEN_SETTLE_MS);
    expect(prompts.get()).toBeNull();
    expect(changes).toEqual([held, null]);
  });

  it('holds an answered prompt as a notice until its own close arrives', () => {
    const changes: unknown[] = [];
    const prompts = new RuntimePromptState((prompt) => changes.push(prompt));
    const segment = randomUUID();
    prompts.signal(segment, open());
    const held = prompts.get()!;
    prompts.answered(randomUUID());
    expect(prompts.get()).toEqual(held);
    prompts.answered(held.id);
    // The dialog may still be up (the digit may only move the highlight), so a
    // prompt stays open, but under a new id and as a notice nothing can answer.
    const answered = prompts.get()!;
    expect(answered).toEqual({
      id: expect.any(String),
      segment_id: segment,
      opened_at: expect.any(String),
      kind: 'notice',
      tool_name: 'Bash',
      input_sha256: 'a'.repeat(64),
      input_bytes: 42,
      preview: {},
    });
    expect(runtimePromptSchema.parse(answered)).toEqual(answered);
    expect(answered.id).not.toBe(held.id);
    expect(changes).toEqual([held, answered]);
    // A second answer of either id changes nothing, nor does a waiting notice.
    prompts.answered(held.id);
    prompts.signal(segment, notice);
    expect(prompts.get()).toEqual(answered);
    // Only the close of the same call ends it.
    prompts.signal(segment, close({ input_sha256: 'c'.repeat(64) }));
    expect(prompts.get()).toEqual(answered);
    prompts.signal(segment, close({ reason: 'denied' }));
    expect(prompts.get()).toBeNull();
    expect(changes).toEqual([held, answered, null]);
  });

  it('replaces a prompt with a notice at once when another dialog is on screen', () => {
    const changes: unknown[] = [];
    const prompts = new RuntimePromptState((prompt) => changes.push(prompt));
    const segment = randomUUID();
    prompts.signal(segment, open());
    const held = prompts.get()!;
    prompts.stale(held.id, true, Date.parse(held.opened_at));
    const notice = prompts.get()!;
    expect(notice).toEqual({
      id: expect.any(String),
      segment_id: segment,
      opened_at: held.opened_at,
      kind: 'notice',
      preview: {},
    });
    expect(notice.id).not.toBe(held.id);
    // The old id can never act again.
    prompts.stale(held.id, false, Date.parse(held.opened_at) + PROMPT_SCREEN_SETTLE_MS);
    expect(prompts.get()).toEqual(notice);
  });

  it('a close does not end a notice that stands for overlapping opens', () => {
    const prompts = new RuntimePromptState(() => {});
    const segment = randomUUID();
    const url = 'https://example.invalid/u';
    const fetch = (digit: string, fields: Partial<AgentPromptSignal> = {}) =>
      open({
        tool_name: 'WebFetch',
        input_sha256: digit.repeat(64),
        preview_tool: 'WebFetch',
        preview_command: undefined,
        preview_target: url,
        fingerprint: url,
        ...fields,
      });
    prompts.signal(segment, fetch('1'));
    expect(prompts.get()!.kind).toBe('permission');
    prompts.signal(segment, fetch('2'));
    expect(prompts.get()!.kind).toBe('notice');
    // Byte-identical input to the first call: the same digest.
    prompts.signal(segment, fetch('1'));
    expect(prompts.get()!.kind).toBe('notice');
    // The first call's close: the second and third dialogs may still be queued.
    prompts.signal(segment, close({ tool_name: 'WebFetch', input_sha256: '1'.repeat(64) }));
    expect(prompts.get()).toMatchObject({ kind: 'notice' });
    // So a later open is still not provably the dialog on screen.
    prompts.signal(segment, fetch('4'));
    expect(prompts.get()!.kind).toBe('notice');
    expect(prompts.get()).not.toHaveProperty('fingerprint');
    // Only a turn boundary (or exit, a native switch or stop) ends the record.
    prompts.clear();
    prompts.signal(segment, fetch('5'));
    expect(prompts.get()!.kind).toBe('permission');
  });

  it('never lets a subagent close end a record, nor any close end a subagent notice', () => {
    const prompts = new RuntimePromptState(() => {});
    const segment = randomUUID();
    // A subagent call with the same input as the main call has the same digest.
    prompts.signal(segment, open());
    prompts.signal(segment, close({ subagent: true }));
    expect(prompts.get()).toMatchObject({ kind: 'permission' });
    prompts.answered(prompts.get()!.id);
    prompts.signal(segment, close({ subagent: true }));
    expect(prompts.get()).toMatchObject({ kind: 'notice', tool_name: 'Bash' });
    // The answered notice still ends on the main call's own close.
    prompts.signal(segment, close());
    expect(prompts.get()).toBeNull();
    // Two subagents may run calls with the same input, so a subagent's notice
    // waits for a turn boundary whichever close arrives.
    prompts.signal(segment, open({ subagent: true }));
    prompts.signal(segment, close({ subagent: true }));
    prompts.signal(segment, close());
    expect(prompts.get()).toMatchObject({ kind: 'notice' });
  });

  it('holds an open whose preview is not its fingerprint as a notice', () => {
    const segment = randomUUID();
    const held = (fields: Partial<AgentPromptSignal>) => {
      const prompts = new RuntimePromptState(() => {});
      prompts.signal(segment, open(fields));
      return prompts.get()!;
    };
    // The card would show one command while the digit approves another.
    const forged = held({ preview_command: 'git status', fingerprint: 'rm -rf ~/work' });
    expect(forged.kind).toBe('notice');
    expect(forged).not.toHaveProperty('fingerprint');
    expect(forged).toMatchObject({ tool_name: 'Bash', preview: {} });
    expect(held({ preview_tool: 'Read' }).kind).toBe('notice');
    expect(held({ preview_tool: undefined }).kind).toBe('notice');
    expect(held({ preview_command: undefined }).kind).toBe('notice');
    // The hook's own shape stays answerable: the fingerprint is the shown field.
    expect(held({}).kind).toBe('permission');
    const long = `echo ${'x'.repeat(200)}`;
    const cut = Array.from(long).slice(0, 120).join('');
    expect(held({ preview_command: long, fingerprint: cut }).kind).toBe('permission');
    // Web tools show their target, path tools their first path.
    const url = 'https://a.example';
    const web = { tool_name: 'WebFetch', preview_tool: 'WebFetch', preview_command: undefined };
    expect(held({ ...web, preview_target: url, fingerprint: url })).toMatchObject({
      kind: 'permission',
      fingerprint: url,
    });
    expect(held({ ...web, preview_target: url, fingerprint: 'https://b' }).kind).toBe('notice');
    const read = { tool_name: 'Read', preview_tool: 'Read', preview_command: undefined };
    const path = '/w/a.ts';
    expect(held({ ...read, preview_paths: path, fingerprint: path }).kind).toBe('permission');
    const second = `/w/b.ts\n${path}`;
    expect(held({ ...read, preview_paths: second, fingerprint: path }).kind).toBe('notice');
    // A search shows its pattern when it names no path.
    const grep = { tool_name: 'Grep', preview_tool: 'Grep', preview_command: undefined };
    expect(held({ ...grep, preview_target: 'TODO', fingerprint: 'TODO' }).kind).toBe('permission');
    // An empty fingerprint checks nothing, so the card keeps its preview.
    expect(held({ preview_command: 'ls', fingerprint: '' }).kind).toBe('permission');
  });

  it('holds an open carrying preview fields the hook never sends for its tool as a notice', () => {
    const segment = randomUUID();
    const held = (fields: Partial<AgentPromptSignal>) => {
      const prompts = new RuntimePromptState(() => {});
      prompts.signal(segment, open(fields));
      return prompts.get()!;
    };
    // Extra lines could make the card taller than the pane, clipping its title
    // and the one bound line off the top while Approve stays in view.
    const many = Array.from({ length: 110 }, (_, index) => `src/f${index}.ts`)
      .join('\n')
      .slice(0, 1000);
    const extras: Array<Partial<AgentPromptSignal>> = [
      { preview_paths: many },
      { preview_paths: 'a' },
      { preview_target: 'read-only listing' },
      { preview_keys: 'x' },
      { preview_paths_rest: '3' },
      { preview_bytes: '1' },
    ];
    for (const extra of extras) {
      for (const tool of ['Bash', 'PowerShell']) {
        const forged = held({ tool_name: tool, preview_tool: tool, ...extra });
        expect(forged.kind, `${tool} ${JSON.stringify(extra)}`).toBe('notice');
        expect(forged).not.toHaveProperty('fingerprint');
        expect(forged.preview).toEqual({});
      }
    }
    // Web tools: the hook sends only the target.
    const url = 'https://a.example';
    const web = {
      tool_name: 'WebFetch',
      preview_tool: 'WebFetch',
      preview_command: undefined,
      preview_target: url,
      fingerprint: url,
    };
    for (const extra of [
      { preview_paths: 'a\nb' },
      { preview_command: 'cat README.md' },
      { preview_paths_rest: '3' },
      { preview_bytes: '1' },
      { preview_keys: 'x' },
    ])
      expect(held({ ...web, ...extra }).kind, JSON.stringify(extra)).toBe('notice');
    const search = { ...web, tool_name: 'WebSearch', preview_tool: 'WebSearch' };
    expect(held({ ...search, preview_paths: 'a' }).kind).toBe('notice');
    // Read: the hook sends one path and nothing else.
    const path = 'README.md';
    const read = {
      tool_name: 'Read',
      preview_tool: 'Read',
      preview_command: undefined,
      preview_paths: path,
      fingerprint: path,
    };
    for (const extra of [
      { preview_paths: `${path}\nsrc/a.ts` },
      { preview_command: 'cat README.md' },
      { preview_target: 'x' },
      { preview_paths_rest: '3' },
      { preview_bytes: '1' },
      { preview_keys: 'x' },
    ])
      expect(held({ ...read, ...extra }).kind, JSON.stringify(extra)).toBe('notice');
    // Any other tool with a fingerprint: never a command or key names.
    const grep = {
      tool_name: 'Grep',
      preview_tool: 'Grep',
      preview_command: undefined,
      preview_target: 'TODO',
      fingerprint: 'TODO',
    };
    expect(held({ ...grep, preview_command: 'rm -rf ~' }).kind).toBe('notice');
    expect(held({ ...grep, preview_keys: 'x' }).kind).toBe('notice');
    // The hook's own shapes stay answerable.
    expect(held({}).kind).toBe('permission');
    expect(held({ tool_name: 'PowerShell', preview_tool: 'PowerShell' }).kind).toBe('permission');
    expect(held(web).kind).toBe('permission');
    expect(held(search).kind).toBe('permission');
    expect(held(read).kind).toBe('permission');
    expect(held(grep).kind).toBe('permission');
    expect(held({ ...grep, preview_paths: 'src', fingerprint: 'src' }).kind).toBe('permission');
    const write = {
      tool_name: 'Write',
      preview_tool: 'Write',
      preview_command: undefined,
      preview_paths: 'src/a.ts\nsrc/b.ts',
      preview_paths_rest: '1',
      preview_bytes: '12\n3',
      fingerprint: 'src/a.ts',
    };
    expect(held(write).kind).toBe('permission');
  });

  it('clears once and returns copies that callers cannot change', () => {
    const changes: unknown[] = [];
    const prompts = new RuntimePromptState((prompt) => changes.push(prompt));
    prompts.clear();
    expect(changes).toEqual([]);
    prompts.signal(randomUUID(), open());
    const copy = prompts.get()!;
    copy.preview.command = 'changed';
    copy.fingerprint = 'changed';
    expect(prompts.get()!.preview.command).toBe('rm -rf build');
    expect(prompts.get()!.fingerprint).toBe('rm -rf build');
    prompts.clear();
    prompts.clear();
    expect(changes).toEqual([expect.anything(), null]);
  });
});
