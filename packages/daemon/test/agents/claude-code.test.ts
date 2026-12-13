import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Account } from '@puddle/shared';
import { claudeDriver } from '../../src/agents/claude-code/headless.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';

function account(configDir: string): Account {
  return {
    id: 1,
    profile_id: 1,
    agent_type: 'claude-code',
    label: 'work',
    config_dir: configDir,
    logged_in: true,
    skip_permissions_default: false,
    created_at: '2026-01-01T00:00:00Z',
  };
}

describe('claude-code adapter', () => {
  it('omits startup-only transcripts and discovers them after a user message', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-cc-empty-'));
    const project = join(dir, 'projects', 'project');
    mkdirSync(project, { recursive: true });
    const ref = '5b1a2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
    const file = join(project, `${ref}.jsonl`);
    const startup = JSON.stringify({ type: 'system', cwd: '/worktree', subtype: 'bridge_status' });
    writeFileSync(file, startup + '\n');
    expect(await claudeCode.conversationDiscovery!.discover(account(dir))).toEqual([]);
    writeFileSync(
      file,
      startup +
        '\n' +
        JSON.stringify({ type: 'user', cwd: '/worktree', message: { content: 'Hi' } }) +
        '\n',
    );
    expect(await claudeCode.conversationDiscovery!.discover(account(dir))).toEqual([
      expect.objectContaining({ ref, cwd: '/worktree' }),
    ]);
  });

  it('catalogues only files named by a conversation id', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-cc-uuid-'));
    const project = join(dir, 'projects', 'project');
    mkdirSync(project, { recursive: true });
    const ref = '6c2b3d4e-5f60-4b7c-9d8e-0f1a2b3c4d5e';
    const body = JSON.stringify({ type: 'user', cwd: '/worktree', message: { content: 'Hi' } });
    for (const name of [`${ref}.jsonl`, `${ref}.work.jsonl`, 'notes.jsonl'])
      writeFileSync(join(project, name), body + '\n');
    const refs = (await claudeCode.conversationDiscovery!.discover(account(dir))).map(
      (row) => row.ref,
    );
    expect(refs).toEqual([ref]);
  });

  it('names a conflicting transcript copy so it is never read as a conversation', () => {
    const name = claudeCode.conversationShare!.conflictName!;
    expect(name('6c2b3d4e-5f60-4b7c-9d8e-0f1a2b3c4d5e.jsonl', 'work', true)).toBe(
      '6c2b3d4e-5f60-4b7c-9d8e-0f1a2b3c4d5e.jsonl.work.conflict',
    );
    expect(name('MEMORY.md', 'work', true)).toBeNull();
    expect(name('memory', 'work', false)).toBeNull();
  });

  it('previews only the latest assistant text, excluding tool results and older turns', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-cc-preview-'));
    const project = join(dir, 'projects', 'test-project');
    mkdirSync(project, { recursive: true });
    const file = join(project, 'conversation.jsonl');
    const records = [
      { type: 'user', message: { content: 'Fix notifications' } },
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: 'Private reasoning' },
            { type: 'text', text: 'Added conversation previews.' },
          ],
        },
      },
      {
        type: 'user',
        message: {
          content: [{ type: 'tool_result', content: 'Tool output must not become the preview' }],
        },
      },
    ];
    writeFileSync(
      file,
      records.map((record) => JSON.stringify(record)).join('\n') + '\n{"partial":',
    );
    expect(await claudeCode.notificationOutput!('conversation', account(dir))).toBe(
      'Added conversation previews.',
    );
    writeFileSync(
      file,
      [...records, { type: 'user', message: { content: 'Now do something else' } }]
        .map((record) => JSON.stringify(record))
        .join('\n'),
    );
    expect(await claudeCode.notificationOutput!('conversation', account(dir))).toBeNull();
  });
  it('seeds a fresh config dir so the first-run wizard never runs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-cc-'));
    claudeCode.prepareConfigDir!(dir);
    const state = JSON.parse(readFileSync(join(dir, '.claude.json'), 'utf8')) as Record<
      string,
      unknown
    >;
    // The wizard re-runs login and discards --session-id; this flag skips it.
    expect(state['hasCompletedOnboarding']).toBe(true);
  });

  it('sums assistant token usage across conversations, or null when none', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-cc-'));
    expect(await claudeCode.usageStats!(account(dir))).toBeNull();

    const project = join(dir, 'projects', '-Users-alice-src-my-repo');
    mkdirSync(project, { recursive: true });
    const line = (usage: Record<string, number>) =>
      `${JSON.stringify({ type: 'assistant', message: { usage } })}\n`;
    writeFileSync(
      join(project, 'a.jsonl'),
      line({ input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 5 }) +
        '{"type":"user"}\n' + // non-assistant rows ignored
        line({ input_tokens: 50, output_tokens: 10, cache_creation_input_tokens: 3 }),
    );
    writeFileSync(join(project, 'b.jsonl'), line({ input_tokens: 7, output_tokens: 1 }));

    const usage = await claudeCode.usageStats!(account(dir));
    expect(usage).toEqual({
      input_tokens: 157,
      output_tokens: 31,
      cache_read_input_tokens: 5,
      cache_creation_input_tokens: 3,
      message_count: 3,
    });
  });

  it('reads the session name from the transcript: agent-name wins, else ai-title', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-cc-'));
    const ref = '67194578-8ea8-484a-bb7d-6698b3049cc4';
    // No transcript yet → no name.
    expect(claudeCode.sessionTitle!(ref, account(dir))).toBeNull();

    const project = join(dir, 'projects', '-Users-alice-src-my-repo');
    mkdirSync(project, { recursive: true });
    const path = join(project, `${ref}.jsonl`);

    // ai-title only → that is the name.
    writeFileSync(
      path,
      '{"type":"user"}\n' +
        `${JSON.stringify({ type: 'ai-title', aiTitle: 'Fix the flaky auth test' })}\n`,
    );
    expect(claudeCode.sessionTitle!(ref, account(dir))).toBe('Fix the flaky auth test');

    // An explicit agent-name overrides the generated ai-title.
    writeFileSync(
      path,
      `${JSON.stringify({ type: 'ai-title', aiTitle: 'Fix the flaky auth test' })}\n` +
        `${JSON.stringify({ type: 'agent-name', agentName: 'auth-fix' })}\n`,
    );
    expect(claudeCode.sessionTitle!(ref, account(dir))).toBe('auth-fix');

    // Normalised: whitespace collapsed, trimmed, capped.
    writeFileSync(path, `${JSON.stringify({ type: 'ai-title', aiTitle: '  a\t b  ' })}\n`);
    expect(claudeCode.sessionTitle!(ref, account(dir))).toBe('a b');
  });

  it('finds a title near the head even when the transcript has since grown large', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-cc-'));
    const ref = 'aaaaaaaa-8ea8-484a-bb7d-6698b3049cc4';
    const project = join(dir, 'projects', '-Users-alice-src-my-repo');
    mkdirSync(project, { recursive: true });
    // Title lands early; a fat body follows with no further title line, pushing
    // it out of the tail window — the head fallback must still find it.
    const filler = `${'{"type":"assistant","message":{"usage":{}}}'.padEnd(500, ' ')}\n`.repeat(
      1000,
    );
    writeFileSync(
      join(project, `${ref}.jsonl`),
      `${JSON.stringify({ type: 'ai-title', aiTitle: 'early title' })}\n${filler}`,
    );
    expect(claudeCode.sessionTitle!(ref, account(dir))).toBe('early title');
  });

  it('finds conversations in any escaped project dir, and only real ones', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-cc-'));
    const ref = '67194578-8ea8-484a-bb7d-6698b3049cc4';
    // No projects dir at all → no conversation.
    expect(await claudeCode.hasConversation!(ref, account(dir))).toBe(false);
    // A worktree session's dir was named after the main repository root on
    // 2.1.208 and after the worktree itself on 2.1.303 (check 7), so the
    // lookup must scan project dirs rather than derive one from the cwd.
    const project = join(dir, 'projects', '-Users-alice-src-my-repo');
    mkdirSync(project, { recursive: true });
    expect(await claudeCode.hasConversation!(ref, account(dir))).toBe(false);
    writeFileSync(join(project, `${ref}.jsonl`), '{}\n');
    expect(await claudeCode.hasConversation!(ref, account(dir))).toBe(true);
    expect(await claudeCode.hasConversation!('someone-else', account(dir))).toBe(false);
  });

  it('passes the per-launch settings file to launch and resume when the daemon wrote one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-cc-settings-'));
    const sessionId = '0b6f6a1e-2f4c-4d1a-9c55-6a1c0e9b2d3f';
    const opts = { worktreePath: '/w', sessionId, skipPermissions: true, configDir: dir };
    expect(claudeCode.launchArgs({ ...opts, prompt: 'go' })).toEqual([
      '--session-id',
      sessionId,
      '--dangerously-skip-permissions',
      'go',
    ]);
    const file = join(dir, 'puddle-launch', `${sessionId}.json`);
    mkdirSync(join(dir, 'puddle-launch'));
    writeFileSync(file, '{}\n');
    expect(claudeCode.launchArgs({ ...opts, prompt: 'go' })).toEqual([
      '--session-id',
      sessionId,
      '--settings',
      file,
      '--dangerously-skip-permissions',
      'go',
    ]);
    expect(claudeCode.resumeArgs('ref-1', { ...opts, prompt: 'note' })).toEqual([
      '--resume',
      'ref-1',
      '--settings',
      file,
      '--dangerously-skip-permissions',
      'note',
    ]);
    // Without the config dir (an older caller) there is no flag.
    const { configDir: _configDir, ...bare } = opts;
    expect(claudeCode.launchArgs(bare)).toEqual([
      '--session-id',
      sessionId,
      '--dangerously-skip-permissions',
    ]);
  });

  it('puts the continue prompt after --resume <ref> as one final argument', () => {
    const prompt =
      'This session moved to another account because the previous one reached its usage limit.\n' +
      'Continue from where you stopped.';
    const opts = { worktreePath: '/w', sessionId: 's', skipPermissions: false, prompt };
    const args = claudeCode.resumeArgs('ref-1', opts);
    expect(args).toEqual(['--resume', 'ref-1', prompt]);
    expect(args.slice(0, 2)).toEqual(['--resume', 'ref-1']);
    expect(args.at(-1)).toBe(prompt);
    // A manual migration sends no prompt, so nothing follows the ref.
    expect(claudeCode.resumeArgs('ref-1', { ...opts, prompt: undefined })).toEqual([
      '--resume',
      'ref-1',
    ]);
  });

  it('passes a stored model and effort as separate arguments before the prompt', () => {
    const opts = { worktreePath: '/w', sessionId: 's', skipPermissions: false, prompt: 'go' };
    const chosen = { ...opts, model: 'sonnet', effort: 'high' as const };
    expect(claudeCode.launchArgs(chosen)).toEqual([
      '--session-id',
      's',
      '--model',
      'sonnet',
      '--effort',
      'high',
      'go',
    ]);
    expect(claudeCode.resumeArgs('ref-1', chosen)).toEqual([
      '--resume',
      'ref-1',
      '--model',
      'sonnet',
      '--effort',
      'high',
      'go',
    ]);
    // Either alone, and neither when both are null or absent.
    expect(claudeCode.launchArgs({ ...opts, model: 'opus[1m]', effort: null })).toEqual([
      '--session-id',
      's',
      '--model',
      'opus[1m]',
      'go',
    ]);
    expect(claudeCode.resumeArgs('ref-1', { ...opts, model: null, effort: 'max' })).toEqual([
      '--resume',
      'ref-1',
      '--effort',
      'max',
      'go',
    ]);
    expect(claudeCode.launchArgs({ ...opts, model: null, effort: null })).toEqual([
      '--session-id',
      's',
      'go',
    ]);
    expect(claudeCode.resumeArgs('ref-1', opts)).toEqual(['--resume', 'ref-1', 'go']);
    const driver = claudeDriver({
      account: { config_dir: '/nowhere' },
      opts: { ...chosen, prompt: undefined },
      args: [],
      signalUrl: 'http://127.0.0.1:1',
      signalNonce: 'n',
    });
    const { args } = driver.command('ref-2', 'hello');
    expect(args.slice(args.indexOf('--resume'))).toEqual([
      '--resume',
      'ref-2',
      '--model',
      'sonnet',
      '--effort',
      'high',
    ]);
  });

  it('declares its model and effort catalogue', () => {
    const catalogue = claudeCode.launchOptions!;
    // What `claude --help` lists for --effort and names for --model (2.1.303), then haiku.
    expect(catalogue.efforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(catalogue.models.map((model) => model.value)).toEqual([
      'fable',
      'opus',
      'sonnet',
      'haiku',
    ]);
  });

  it('passes the per-launch settings file to each headless turn', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-cc-headless-settings-'));
    const sessionId = '1c7f6a1e-2f4c-4d1a-9c55-6a1c0e9b2d3f';
    const file = join(dir, 'puddle-launch', `${sessionId}.json`);
    mkdirSync(join(dir, 'puddle-launch'));
    writeFileSync(file, '{}\n');
    const driver = claudeDriver({
      account: { config_dir: dir },
      opts: { worktreePath: '/w', sessionId, skipPermissions: false },
      args: [],
      signalUrl: 'http://127.0.0.1:1',
      signalNonce: 'n',
    });
    const { args } = driver.command('ref-2', 'hello');
    expect(args.slice(args.indexOf('--resume'))).toEqual(['--resume', 'ref-2', '--settings', file]);
  });

  it('catalogues cached normalised metadata without reading full transcripts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-cc-'));
    const ref = '77194578-8ea8-484a-bb7d-6698b3049cc4';
    const project = join(dir, 'projects', '-Users-alice-src-my-repo');
    mkdirSync(project, { recursive: true });
    writeFileSync(
      join(project, `${ref}.jsonl`),
      `${JSON.stringify({ type: 'user', cwd: '/worktree' })}\n` +
        `${JSON.stringify({ type: 'ai-title', aiTitle: 'Native title' })}\n`,
    );
    const first = await claudeCode.conversationDiscovery?.discover(account(dir));
    expect(first).toEqual([
      expect.objectContaining({ ref, cwd: '/worktree', title: 'Native title' }),
    ]);
    expect(await claudeCode.conversationDiscovery?.discover(account(dir))).toEqual(first);
  });
});
