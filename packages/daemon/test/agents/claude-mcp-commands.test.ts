import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Account } from '@puddle/shared';
import { claudeCode } from '../../src/agents/claude-code/index.js';

/**
 * The migration preflight marks an account's configured stdio MCP servers, which
 * restart on the other account. Commands and arguments only: environment values
 * and every other key of `.claude.json` are never returned.
 */

function account(configDir: string): Account {
  return {
    id: 1,
    profile_id: 'fixture',
    agent_type: 'claude-code',
    label: 'fixture',
    config_dir: configDir,
    skip_permissions_default: false,
    logged_in: false,
    created_at: '2026-01-01T00:00:00Z',
  };
}

function dirs() {
  const root = mkdtempSync(join(tmpdir(), 'puddle-cc-mcp-'));
  const config = join(root, 'config');
  const worktree = join(root, 'work');
  mkdirSync(config);
  mkdirSync(worktree);
  return { config, worktree };
}

describe('Claude MCP server commands', () => {
  it('reads user, local and project stdio servers without their environment', async () => {
    const { config, worktree } = dirs();
    writeFileSync(
      join(config, '.claude.json'),
      JSON.stringify({
        userID: 'secret-user',
        mcpServers: {
          user: {
            type: 'stdio',
            command: 'npx',
            args: ['-y', '@scope/user'],
            env: { TOKEN: 'secret-token' },
          },
          remote: { type: 'http', url: 'https://example.invalid/mcp' },
          broken: { command: 42 },
        },
        projects: {
          [worktree]: { mcpServers: { local: { command: '/opt/local-server' } } },
          '/elsewhere': { mcpServers: { other: { command: 'other-server' } } },
        },
      }),
    );
    writeFileSync(
      join(worktree, '.mcp.json'),
      JSON.stringify({ mcpServers: { project: { command: 'node', args: ['server.js'] } } }),
    );
    const commands = await claudeCode.mcpServerCommands!(account(config), worktree);
    expect(commands).toEqual([
      { command: 'npx', args: ['-y', '@scope/user'] },
      { command: '/opt/local-server', args: [] },
      { command: 'node', args: ['server.js'] },
    ]);
    expect(JSON.stringify(commands)).not.toContain('secret');
  });

  it('ignores missing and corrupt files and a symlinked account file', async () => {
    const { config, worktree } = dirs();
    expect(await claudeCode.mcpServerCommands!(account(config), worktree)).toEqual([]);
    writeFileSync(join(worktree, '.mcp.json'), '{ not json');
    const elsewhere = join(worktree, 'elsewhere.json');
    writeFileSync(elsewhere, JSON.stringify({ mcpServers: { x: { command: 'x' } } }));
    symlinkSync(elsewhere, join(config, '.claude.json'));
    expect(await claudeCode.mcpServerCommands!(account(config), worktree)).toEqual([]);
  });

  it('follows a project .mcp.json link only to a file inside the worktree', async () => {
    const { config, worktree } = dirs();
    const servers = JSON.stringify({ mcpServers: { x: { command: 'x' } } });
    const outside = join(config, 'outside.json');
    writeFileSync(outside, servers);
    symlinkSync(outside, join(worktree, '.mcp.json'));
    expect(await claudeCode.mcpServerCommands!(account(config), worktree)).toEqual([]);
    rmSync(join(worktree, '.mcp.json'));
    mkdirSync(join(worktree, 'config'));
    writeFileSync(join(worktree, 'config', 'mcp.json'), servers);
    symlinkSync(join('config', 'mcp.json'), join(worktree, '.mcp.json'));
    expect(await claudeCode.mcpServerCommands!(account(config), worktree)).toEqual([
      { command: 'x', args: [] },
    ]);
  });

  it('refuses a project file over the bound', async () => {
    const { config, worktree } = dirs();
    const servers = JSON.stringify({ mcpServers: { x: { command: 'x' } } });
    writeFileSync(join(worktree, '.mcp.json'), servers + ' '.repeat(1024 * 1024));
    expect(await claudeCode.mcpServerCommands!(account(config), worktree)).toEqual([]);
    writeFileSync(join(worktree, '.mcp.json'), servers);
    expect(await claudeCode.mcpServerCommands!(account(config), worktree)).toEqual([
      { command: 'x', args: [] },
    ]);
  });
});
