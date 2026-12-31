import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION } from '../src/protocol.js';

// A copy of the table in docs/roadmap/upstream-merge.md 2.1: the fork's application minors
// 37..109 moved to 47..119 in their old order. `key` is a phrase of that minor's comment line
// in protocol.ts, so a number that kept its old meaning, or moved twice, is caught.
const FORK: ReadonlyArray<readonly [old: number, next: number, key: string]> = [
  [37, 47, 'transcriptRetentionDays'],
  [38, 48, 'sharedAgentConfig'],
  [39, 49, 'shared config apply, adopt and reset'],
  [40, 50, 'shared config item digests'],
  [41, 51, 'limit_reached_at'],
  [42, 52, 'migration preflight route'],
  [43, 53, 'autoContinue'],
  [44, 54, 'profile parity route'],
  [45, 55, 'session transcript route'],
  [46, 56, 'optional terminal tab view'],
  [47, 57, 'WS transcript subscriptions'],
  [48, 58, 'cut flags'],
  [49, 59, 'a subagent'],
  [50, 60, 'pending_prompt'],
  [51, 61, 'prompt answer route'],
  [52, 62, 'attachments into uploads/'],
  [53, 63, 'session model and effort'],
  [54, 64, 'agent settings route'],
  [55, 65, 'chat project creation'],
  [56, 66, 'account usage answers from the last reading'],
  [57, 67, 'private host-control Shut down'],
  [58, 68, 'first prompt too long'],
  [59, 69, '`unsafe_repository`'],
  [60, 70, 'optional `platform`'],
  [61, 71, '`source_stranded`'],
  [62, 72, 'proven host control on Windows'],
  [63, 73, 'view=list'],
  [64, 74, 'Shut down on a native Windows host'],
  [65, 75, '`supervisor_left`'],
  [66, 76, "sends the profile's continue message"],
  [67, 77, '`account_switching`'],
  [68, 78, '`resumed` marker'],
  [69, 79, 'also continues a running turn'],
  [70, 80, '`folder_trust`'],
  [71, 81, '`limit_model`'],
  [72, 82, '`agent_usage` counts only'],
  [73, 83, 'the login watch'],
  [74, 84, '`account_import`'],
  [75, 85, '`single_account`'],
  [76, 86, '`skip_downgrade_check`'],
  [77, 87, 'Claude app export imports'],
  [78, 88, 'reads of the Claude app archive'],
  [79, 89, 'past-chat search'],
  [80, 90, 'past-chat links'],
  [81, 91, '`reveal`'],
  [82, 92, '`historySkill`'],
  [83, 93, 'local agent history routes'],
  [84, 94, 'history skill report'],
  [85, 95, 'continue preflight'],
  [86, 96, 'continue operation'],
  [87, 97, 'project memory'],
  [88, 98, 'artifact chats'],
  [89, 99, '`huddle_folder_trust_required`'],
  [90, 100, 'huddle parameter editor `permissions`'],
  [91, 101, '`stop-completed`'],
  [92, 102, '`quietPaging: 1`'],
  [93, 103, 'latest run read'],
  [94, 104, '`effort_unsupported`'],
  [95, 105, 'owner settings of peer agents'],
  [96, 106, 'local agent peer routes'],
  [97, 107, '`model` and `effort` on puddlang spawn options'],
  [98, 108, 'start, `POST /agent-peer/chats`'],
  [99, 109, 'asks, `POST /agent-peer/chats/:id/asks`'],
  [100, 110, '`PUT /agent-peer/chats/:id/settings`'],
  [101, 111, '`POST /agent-peer/relays`'],
  [102, 112, 'nullable `reason` on a peer ask record'],
  [103, 113, 'the efforts `ultra` and `persistent`'],
  [104, 114, '`peer_prompt_unsent`'],
  [105, 115, '`permission_needed`'],
  [106, 116, '/peer/hand-back'],
  [107, 117, '`POST /agent-peer/move`'],
  [108, 118, '/peer/move/:move_id/note'],
  [109, 119, 'transcript entry kind `recap`'],
];

// Upstream's own minors 37..46 (the plan's 2.1). Each may be in the tree only with upstream's
// comment line, which the merges bring.
const UPSTREAM: ReadonlyArray<readonly [minor: number, key: string]> = [
  [37, 'command flags'],
  [38, 'last observed prompt timestamp'],
  [39, 'terminal history pages'],
  [40, 'predictive terminal scrollback'],
  [41, 'SSH output pacing'],
  [42, 'incremental terminal reattachment'],
  [43, 'compact workspace overviews'],
  [44, 'SSH worktree invalidations'],
  [45, 'media thumbnails'],
  [46, 'SSH bulk forwards'],
];

// Fork minors added after the move, each with its comment line (the plan's 2.3).
const LATER: ReadonlyArray<readonly [minor: number, key: string]> = [[120, 'upstream 0.6.4']];

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const protocolSource = readFileSync(join(root, 'packages/shared/src/protocol.ts'), 'utf8');

/** The text of each `// 28.n:` comment entry, its continuation lines joined. */
function entries(): Map<number, string> {
  const found = new Map<number, string>();
  let current: number | null = null;
  for (const line of protocolSource.split('\n')) {
    const start = /^\/\/ 28\.(\d+): ?(.*)$/.exec(line);
    if (start) {
      current = Number(start[1]);
      expect(found.has(current), `two entries for 28.${current}`).toBe(false);
      found.set(current, start[2]!);
    } else if (current !== null && line.startsWith('// ') && !/^\/\/ \d+\.\d+/.test(line)) {
      found.set(current, `${found.get(current)!} ${line.slice(3)}`);
    } else {
      current = null;
    }
  }
  return found;
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(ts|tsx|mts|mjs)$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : [];
  });
}

/** Every `{ major: 28, minor: n }` in product source, split over lines or not. */
function floors(): Array<{ file: string; minor: number }> {
  const packages = ['shared', 'web', 'cli', 'daemon', 'connector', 'desktop'];
  return packages.flatMap((name) =>
    sourceFiles(join(root, 'packages', name, 'src')).flatMap((file) =>
      [...readFileSync(file, 'utf8').matchAll(/major:\s*28,\s*minor:\s*(\d+)\b/g)].map((match) => ({
        file: relative(root, file).replaceAll('\\', '/'),
        minor: Number(match[1]),
      })),
    ),
  );
}

describe('fork application minors above upstream', () => {
  it('keeps the copied table in its old order, ten above', () => {
    expect(FORK.map(([old]) => old)).toEqual(Array.from({ length: 73 }, (_, i) => 37 + i));
    for (const [old, next] of FORK) expect(next).toBe(old + 10);
    expect(PROTOCOL_VERSION.major).toBe(28);
    expect(PROTOCOL_VERSION.minor).toBeGreaterThanOrEqual(119);
  });

  it('gives each fork minor its comment line at its new number', () => {
    const lines = entries();
    for (const [old, next, key] of FORK) {
      expect(lines.get(next), `28.${next} (was 28.${old})`).toContain(key);
    }
  });

  it('holds upstream text alone at 37 to 46', () => {
    const lines = entries();
    for (const [minor, key] of UPSTREAM) {
      const text = lines.get(minor);
      if (text !== undefined) expect(text, `28.${minor}`).toContain(key);
    }
  });

  it('names a known minor in every feature floor', () => {
    const lines = entries();
    const fork = new Set(FORK.map(([, next]) => next));
    const upstream = new Map([...UPSTREAM, ...LATER]);
    const found = floors();
    expect(found.length).toBeGreaterThan(40);
    const wrong = found.filter(({ minor }) => {
      if (minor > PROTOCOL_VERSION.minor) return true;
      if (minor < 37) return false;
      if (fork.has(minor)) return false;
      const key = upstream.get(minor);
      return key === undefined || !lines.get(minor)?.includes(key);
    });
    expect(wrong).toEqual([]);
  });
});
