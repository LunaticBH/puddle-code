import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { execPath } from 'node:process';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  installStatusLine,
  readLiveRateLimits,
  readLiveUsage,
} from '../../src/agents/claude-code/statusline.js';
import { claudeRuntimeAssets } from '../../src/agents/claude-code/runtime-assets.js';
import { pinRuntimeAssets } from '../../src/runtime/execution/assets.js';
import { powershellLiteral } from '../../src/agents/shell-quote.js';
import { hookArgs, runHook } from '../helpers/hook-commands.js';

/**
 * The command an earlier owner wrote. POSIX: upstream's two JSON literals.
 * Windows: the earlier fork's direct form, `& '<node>' '<helper>'` encoded for
 * Windows PowerShell, without the dispatcher (its Node path had a space).
 */
function legacyCommand(script: string): string {
  if (process.platform !== 'win32') return `${JSON.stringify(execPath)} ${JSON.stringify(script)}`;
  const payload = `& ${powershellLiteral(execPath)} ${powershellLiteral(script)}`;
  return `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${Buffer.from(payload, 'utf16le').toString('base64')}`;
}

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'puddle-sl-'));
  homes.push(dir);
  installStatusLine(dir);
  return {
    dir,
    run: (input: string) =>
      execFileSync(execPath, [join(dir, 'puddle-statusline.mjs')], {
        input,
        encoding: 'utf8',
        env: { HOME: dir },
      }),
  };
}

describe('claude-code status line capture', () => {
  it('migrates only the owned legacy command and keeps pinned usage in the managed account', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-sl-'));
    homes.push(dir);
    const owner = join(dir, 'owner');
    mkdirSync(owner, { mode: 0o700 });
    const env = pinRuntimeAssets(owner, claudeRuntimeAssets());
    const legacy = legacyCommand(join(dir, 'puddle-statusline.mjs'));
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ statusLine: { type: 'command', command: legacy, padding: 2 } }),
    );
    installStatusLine(dir);
    const settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as {
      statusLine: { command: string; padding: number };
    };
    expect(settings.statusLine.command).not.toBe(legacy);
    if (process.platform !== 'win32')
      expect(settings.statusLine.command).toContain('puddle-claude-hooks-v2.sh');
    expect(settings.statusLine.padding).toBe(2);
    writeFileSync(
      join(dir, 'puddle-statusline.mjs'),
      'throw new Error("account helper replaced");',
    );
    const line = await runHook(
      { command: settings.statusLine.command },
      JSON.stringify({ context_window: { used_percentage: 12 } }),
      { ...env, CLAUDE_CONFIG_DIR: dir },
    );
    expect(line.code).toBe(0);
    expect(line.stdout).toContain('12%');
    expect(readLiveUsage(dir)?.context_used_percentage).toBe(12);
    expect(existsSync(join(owner, 'helpers/puddle-status.json'))).toBe(false);
    for (const custom of [
      `${legacy} --custom`,
      `"/bin/echo" ${JSON.stringify(join(dir, 'puddle-statusline.mjs'))}`,
    ]) {
      writeFileSync(
        join(dir, 'settings.json'),
        JSON.stringify({ statusLine: { type: 'command', command: custom } }),
      );
      installStatusLine(dir);
      expect(JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')).statusLine.command).toBe(
        custom,
      );
    }
  });
  it('installs a statusLine command without clobbering an existing one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-sl-'));
    homes.push(dir);
    installStatusLine(dir);
    const settings = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as {
      statusLine?: { command: string };
    };
    // On Windows the helper name may sit inside an encoded PowerShell payload.
    expect(hookArgs({ command: settings.statusLine!.command })).toContain('puddle-statusline.mjs');

    // A user-defined status line is respected on re-install.
    writeFileSync(
      join(dir, 'settings.json'),
      JSON.stringify({ statusLine: { type: 'command', command: 'mine' } }),
    );
    installStatusLine(dir);
    const after = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) as {
      statusLine?: { command: string };
    };
    expect(after.statusLine?.command).toBe('mine');
  });

  it('the helper records the fields puddle surfaces and prints a status line', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-sl-'));
    homes.push(dir);
    installStatusLine(dir);
    expect(readLiveUsage(dir)).toBeNull(); // nothing captured yet

    // Feed the helper a real-shaped payload exactly as Claude Code would.
    const payload = JSON.stringify({
      context_window: { used_percentage: 42.7 },
      cost: { total_cost_usd: 0 },
      model: { display_name: 'Fable 5' },
    });
    const line = execFileSync(execPath, [join(dir, 'puddle-statusline.mjs')], {
      env: { HOME: dir },
      input: payload,
      encoding: 'utf8',
    });
    expect(line).toContain('Fable 5');
    expect(line).toContain('43%'); // rounded

    const usage = readLiveUsage(dir);
    expect(usage?.context_used_percentage).toBe(42.7);
    expect(usage?.model).toBe('Fable 5');
    expect(typeof usage?.captured_at).toBe('string');
  });

  it('tolerates a malformed payload without writing junk', () => {
    const dir = mkdtempSync(join(tmpdir(), 'puddle-sl-'));
    homes.push(dir);
    installStatusLine(dir);
    const line = execFileSync(execPath, [join(dir, 'puddle-statusline.mjs')], {
      env: { HOME: dir },
      input: 'not json',
      encoding: 'utf8',
    });
    expect(line).toBe('');
    expect(existsSync(join(dir, 'puddle-status.json'))).toBe(false);
  });

  it('drains excessive input without retaining it or replacing the last useful status', () => {
    const f = fixture();
    f.run(JSON.stringify({ context_window: { used_percentage: 15 } }));
    const before = readFileSync(join(f.dir, 'puddle-status.json'), 'utf8');
    expect(f.run(JSON.stringify({ unused: 'x'.repeat(1024 * 1024) }))).toBe('');
    expect(readFileSync(join(f.dir, 'puddle-status.json'), 'utf8')).toBe(before);
    // The bound measures encoded bytes, including multibyte input.
    expect(f.run(JSON.stringify({ unused: '漢'.repeat(24 * 1024) }))).toBe('');
    expect(readFileSync(join(f.dir, 'puddle-status.json'), 'utf8')).toBe(before);
  });

  it.each([
    {
      context_window: { used_percentage: -1 },
      cost: { total_cost_usd: { large: 'x'.repeat(8000) } },
      model: { display_name: ['invalid'] },
    },
    {
      context_window: { used_percentage: 101 },
      cost: { total_cost_usd: -1 },
      model: { display_name: 'x'.repeat(257) },
    },
  ])('records only bounded typed fields from an unexpected payload', (payload) => {
    const f = fixture();
    expect(f.run(JSON.stringify(payload))).toBe('');
    expect(readLiveUsage(f.dir)).toMatchObject({
      context_used_percentage: null,
      total_cost_usd: null,
      model: null,
    });
    expect(readFileSync(join(f.dir, 'puddle-status.json')).length).toBeLessThan(4096);
  });

  it('keeps Unicode model text but removes terminal control characters', () => {
    const f = fixture();
    expect(f.run(JSON.stringify({ model: { display_name: '模型\u001b\n\u0007' } }))).toBe('模型');
    expect(readLiveUsage(f.dir)?.model).toBe('模型');
  });

  describe('rate limits', () => {
    const resets = 1_765_000_000;

    it('records both windows when the payload carries them', () => {
      const f = fixture();
      f.run(
        JSON.stringify({
          context_window: { used_percentage: 10 },
          rate_limits: {
            five_hour: { used_percentage: 37.5, resets_at: resets },
            seven_day: { used_percentage: 81, resets_at: resets + 86_400 },
          },
        }),
      );
      const limits = readLiveRateLimits(f.dir);
      expect(limits).toEqual({
        captured_at: expect.any(String),
        five_hour: {
          used_percentage: 37.5,
          resets_at: new Date(resets * 1000).toISOString(),
        },
        seven_day: {
          used_percentage: 81,
          resets_at: new Date((resets + 86_400) * 1000).toISOString(),
        },
      });
      expect(limits?.captured_at).toBe(readLiveUsage(f.dir)?.captured_at);
      // The usage route's object keeps its four fields: no wire change.
      expect(Object.keys(readLiveUsage(f.dir) ?? {}).sort()).toEqual([
        'captured_at',
        'context_used_percentage',
        'model',
        'total_cost_usd',
      ]);
    });

    it('records the one window a payload carries', () => {
      const f = fixture();
      f.run(
        JSON.stringify({ rate_limits: { seven_day: { used_percentage: 4, resets_at: resets } } }),
      );
      expect(readLiveRateLimits(f.dir)).toMatchObject({
        five_hour: null,
        seven_day: { used_percentage: 4 },
      });
      const stored = JSON.parse(readFileSync(join(f.dir, 'puddle-status.json'), 'utf8')) as {
        rate_limits?: Record<string, unknown>;
      };
      expect(Object.keys(stored.rate_limits ?? {})).toEqual(['seven_day']);
    });

    it('records no rate limits when the payload has none', () => {
      const f = fixture();
      f.run(
        JSON.stringify({
          rate_limits: { five_hour: { used_percentage: 50, resets_at: resets } },
        }),
      );
      expect(readLiveRateLimits(f.dir)).not.toBeNull();
      // A later update without them (a new session before its first API
      // response) leaves no stale windows behind.
      f.run(JSON.stringify({ context_window: { used_percentage: 3 } }));
      const stored = JSON.parse(readFileSync(join(f.dir, 'puddle-status.json'), 'utf8')) as Record<
        string,
        unknown
      >;
      expect('rate_limits' in stored).toBe(false);
      expect(readLiveRateLimits(f.dir)).toBeNull();
      expect(readLiveUsage(f.dir)?.context_used_percentage).toBe(3);
      for (const rateLimits of [null, {}, 'x', [], { five_hour: null, seven_day: 'x' }]) {
        f.run(JSON.stringify({ rate_limits: rateLimits }));
        expect(readLiveRateLimits(f.dir)).toBeNull();
      }
    });

    it.each([
      { used_percentage: 101, resets_at: resets },
      { used_percentage: -1, resets_at: resets },
      { used_percentage: '50', resets_at: resets },
      { used_percentage: null, resets_at: resets },
      { resets_at: resets },
    ])('drops a window without a usable percentage: %j', (window) => {
      const f = fixture();
      f.run(
        JSON.stringify({
          rate_limits: { five_hour: window, seven_day: { used_percentage: 1, resets_at: resets } },
        }),
      );
      expect(readLiveRateLimits(f.dir)).toMatchObject({
        five_hour: null,
        seven_day: { used_percentage: 1 },
      });
    });

    it('keeps a window with an unusable reset time and stores only bounded fields', () => {
      const f = fixture();
      for (const resetsAt of ['soon', -5, 0, 1e15, null, { at: 1 }, undefined]) {
        f.run(
          JSON.stringify({
            rate_limits: {
              five_hour: { used_percentage: 20, resets_at: resetsAt, extra: 'x'.repeat(3000) },
              spend_limit: { used_percentage: 5 },
            },
          }),
        );
        expect(readLiveRateLimits(f.dir)).toMatchObject({
          five_hour: { used_percentage: 20, resets_at: null },
          seven_day: null,
        });
        const raw = readFileSync(join(f.dir, 'puddle-status.json'), 'utf8');
        expect(raw).not.toContain('extra');
        expect(raw).not.toContain('spend_limit');
        expect(raw.length).toBeLessThan(4096);
      }
    });

    it('refuses malformed stored rate limits without losing the rest of the snapshot', () => {
      const f = fixture();
      const file = join(f.dir, 'puddle-status.json');
      const base = {
        captured_at: new Date().toISOString(),
        context_used_percentage: 9,
        total_cost_usd: null,
        model: null,
      };
      for (const rateLimits of [
        { five_hour: { used_percentage: 200, resets_at: resets } },
        { five_hour: { used_percentage: 10, resets_at: 'x' } },
        { five_hour: { used_percentage: 10, resets_at: 1e15 } },
        { seven_day: [] },
        'x',
        {},
      ]) {
        writeFileSync(file, JSON.stringify({ ...base, rate_limits: rateLimits }));
        expect(readLiveRateLimits(f.dir)).toBeNull();
        expect(readLiveUsage(f.dir)?.context_used_percentage).toBe(9);
      }
    });
  });

  it('refuses oversized or malformed stored metadata without returning unchecked fields', () => {
    const f = fixture();
    const file = join(f.dir, 'puddle-status.json');
    writeFileSync(
      file,
      JSON.stringify({ captured_at: new Date().toISOString(), model: 'x'.repeat(64 * 1024) }),
    );
    expect(readLiveUsage(f.dir)).toBeNull();
    writeFileSync(
      file,
      JSON.stringify({
        captured_at: new Date().toISOString(),
        context_used_percentage: {},
        model: null,
        total_cost_usd: null,
      }),
    );
    expect(readLiveUsage(f.dir)).toBeNull();
    rmSync(file);
    const other = join(f.dir, 'other.json');
    writeFileSync(other, '{}');
    symlinkSync(other, file);
    expect(readLiveUsage(f.dir)).toBeNull();
  });
});
