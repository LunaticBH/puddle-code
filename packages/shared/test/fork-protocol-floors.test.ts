import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FORK_FLOORS } from '../src/fork/floors.js';
import { FORK_LEGACY } from '../src/fork/legacy.js';
import { FORK_PROTOCOL_VERSION } from '../src/fork/protocol.js';
import { PROTOCOL_VERSION } from '../src/protocol.js';

// The floor check of docs/roadmap/fork-protocol-counter.md 5.7. Fork features follow the fork
// counter and official features the application minor, so no fork floor may sit on the
// application axis, and every reader that feeds a gate normalises the peer (D13). It reads the
// tree itself, because a regex over one line misses objects split over lines.

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

const PACKAGES = [
  'shared',
  'web',
  'cli',
  'daemon',
  'connector',
  'desktop',
  'remote',
  'remote-transport',
];
const CODE = /\.(ts|tsx|mts|cts|js|mjs|cjs)$/;
const SKIP = new Set(['node_modules', 'dist', 'coverage', '.vite', 'dist-release']);

function files(dir: string): string[] {
  const absolute = join(root, dir);
  if (!existsSync(absolute)) return [];
  return readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return SKIP.has(entry.name) ? [] : files(path);
    return CODE.test(entry.name) && !entry.name.endsWith('.d.ts') ? [path] : [];
  });
}

/** Product source: every package's `src`. */
const productSource = PACKAGES.flatMap((name) => files(`packages/${name}/src`));
/** Tests, browser fixtures and end-to-end tests. */
const testSource = PACKAGES.flatMap((name) => [
  ...files(`packages/${name}/test`),
  ...files(`packages/${name}/e2e`),
]);
/** Everything the text check reads. */
const allSource = [
  ...productSource,
  ...testSource,
  ...files('packages/web/plugins'),
  ...files('scripts'),
];

const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length;

interface Site {
  file: string;
  line: number;
  text: string;
}

function sites(paths: readonly string[], pattern: RegExp): Site[] {
  return paths.flatMap((file) => {
    const text = read(file);
    return [...text.matchAll(pattern)].map((match) => ({
      file,
      line: lineOf(text, match.index),
      text: match[0].replace(/\s+/g, ' '),
    }));
  });
}

const where = (site: Site) => `${site.file}:${site.line} ${site.text}`;

// A fork number on the application axis, as text: 28.47 to 28.120. Built from parts so this
// file does not match itself.
const forkText = new RegExp(`(?<![\\w.])${28}\\.(4[7-9]|[5-9]\\d|1[01]\\d|120)(?!\\d)`, 'g');

/** Files whose fork numbers name what a legacy peer reports, never a floor (D5). */
const LEGACY_TEXT = [
  'packages/shared/src/fork/legacy.ts',
  'packages/shared/test/fork/',
  'packages/shared/test/fork-protocol-floors.test.ts',
];
const legacy = (file: string) => LEGACY_TEXT.some((allowed) => file.startsWith(allowed));

const protocolSource = read('packages/shared/src/protocol.ts');

/** The text of each protocol comment entry (`// 28.n:` or `// fork n:`), continuations joined. */
function entries(kind: 'application' | 'fork'): Map<number, string> {
  const found = new Map<number, string>();
  const head = kind === 'application' ? /^\/\/ 28\.(\d+): ?(.*)$/ : /^\/\/ fork (\d+): ?(.*)$/;
  const anyHead = /^\/\/ (?:\d+\.\d+|fork \d+):/;
  let current: number | null = null;
  for (const line of protocolSource.split('\n')) {
    const start = head.exec(line);
    if (start) {
      current = Number(start[1]);
      expect(found.has(current), `two ${kind} entries for ${current}`).toBe(false);
      found.set(current, start[2]!);
    } else if (current !== null && line.startsWith('// ') && !anyHead.test(line)) {
      found.set(current, `${found.get(current)!} ${line.slice(3)}`);
    } else {
      current = null;
    }
  }
  return found;
}

// Official minors 37 to 46, each with official's comment line when present.
const OFFICIAL: ReadonlyArray<readonly [minor: number, key: string]> = [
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

describe('the fork protocol counter', () => {
  it('reports official features on the application minor and fork features on the counter', () => {
    expect(PROTOCOL_VERSION).toEqual({ major: 28, minor: 46 });
    expect(FORK_PROTOCOL_VERSION).toBe(Math.max(...FORK_FLOORS.map(({ fork }) => fork)));
  });

  it('keeps the 28.119 rule only while official stays below 119', () => {
    // Tripwire (D5): the merge that brings official 28.119 removes `firstMerge`.
    if ('firstMerge' in FORK_LEGACY)
      expect(PROTOCOL_VERSION.minor, 'remove FORK_LEGACY.firstMerge').toBeLessThan(
        FORK_LEGACY.firstMerge.minor,
      );
  });

  it('keeps the 28.120 rule only while official stays below 120', () => {
    // Tripwire (D5): the merge that brings official 28.120 removes `secondMerge`.
    if ('secondMerge' in FORK_LEGACY)
      expect(PROTOCOL_VERSION.minor, 'remove FORK_LEGACY.secondMerge').toBeLessThan(
        FORK_LEGACY.secondMerge.minor,
      );
  });

  it('gives each table number its comment line on the fork axis', () => {
    const fork = entries('fork');
    for (const { fork: n, phrase } of FORK_FLOORS)
      expect(fork.get(n), `fork ${n}`).toContain(phrase);
    expect([...fork.keys()].filter((n) => !FORK_FLOORS.some((f) => f.fork === n))).toEqual([]);
  });

  it('holds official text alone on the application axis', () => {
    const application = entries('application');
    for (const minor of application.keys())
      expect(minor, `28.${minor} above PROTOCOL_VERSION`).toBeLessThanOrEqual(
        PROTOCOL_VERSION.minor,
      );
    for (const [minor, key] of OFFICIAL) {
      const text = application.get(minor);
      if (text !== undefined) expect(text, `28.${minor}`).toContain(key);
    }
  });

  it('records every table number in fork.md', () => {
    const record = read('packages/shared/protocol/fork.md');
    const missing = FORK_FLOORS.filter(({ fork, application }) => {
      const mark = application
        ? new RegExp(`Application \\*\\*28\\.${application.minor}\\b`)
        : new RegExp(`Fork protocol \\*\\*${fork}\\b`);
      return !mark.test(record);
    }).map(({ fork }) => fork);
    expect(missing).toEqual([]);
  });
});

describe('floors in product source', () => {
  const application = sites(productSource, /major:\s*28,\s*minor:\s*(\d+)\b/g);
  const fork = sites(productSource, /\{\s*fork:\s*(\d+)\s*\}/g);
  const gates = sites(productSource, /supports(?:Application|Fork)Feature\([^;]*?\)/g);

  it('lists every floor and gate call', () => {
    console.info(
      [
        `application floors (${application.length}):`,
        ...application.map(where),
        `fork floors (${fork.length}):`,
        ...fork.map(where),
        `gate calls (${gates.length}):`,
        ...gates.map(where),
      ].join('\n'),
    );
    expect(fork.length).toBeGreaterThan(50);
    expect(gates.filter((g) => g.text.startsWith('supportsForkFeature')).length).toBeGreaterThan(
      35,
    );
  });

  it('names no application minor above PROTOCOL_VERSION', () => {
    const wrong = application.filter(
      ({ text }) => Number(/(\d+)$/.exec(text)![1]) > PROTOCOL_VERSION.minor,
    );
    expect(wrong.map(where)).toEqual([]);
  });

  it('names only fork numbers of the mapping table', () => {
    const known = new Set(FORK_FLOORS.map(({ fork: n }) => n));
    const wrong = fork.filter(({ text }) => !known.has(Number(/(\d+)/.exec(text)![1])));
    expect(wrong.map(where)).toEqual([]);
  });
});

describe('fork numbers as text', () => {
  it('writes no fork number as an application minor outside the legacy rule', () => {
    const wrong = sites(
      allSource.filter((file) => !legacy(file)),
      forkText,
    );
    expect(wrong.map(where)).toEqual([]);
  });

  it('builds no protocol from a minor constant or template in tests', () => {
    const wrong = sites(
      testSource.filter((file) => !legacy(file)),
      new RegExp(`_MINOR\\s*=|${28}\\.\\$\\{`, 'g'),
    );
    expect(wrong.map(where)).toEqual([]);
  });
});

/**
 * Readers that stay raw (5.1): identity checks, the connector relay and host inspection, whose
 * result feeds majors and identity only.
 */
const RAW_READERS = new Map<string, string>([
  ['packages/shared/src/node/control/update-authority.ts', 'exact identity of an update'],
  ['packages/daemon/src/updates/verification/adoption.ts', 'exact identity of an adoption'],
  ['packages/connector/src/upstream.ts', 'relays its own daemon, floors 22.4 and 28.35 only'],
  ['packages/cli/src/lib/auth/host-inspection.ts', 'majors and identity, the 25.7 floor'],
]);

/** Parses of the schemas that embed the version response, and what each does with it. */
const EMBEDDED_READERS = new Map<string, string>([
  ['packages/shared/src/node/host-control.ts', 'keeps `version` raw, normalises `peer`'],
  ['packages/shared/src/node/control/shutdown.ts', 'reads no version'],
  ['packages/cli/src/lib/auth/control-channel.ts', 'host inspection'],
  ['packages/cli/src/lib/auth/host-control-relay.ts', 'relays without reading'],
  ['packages/cli/src/lib/auth/host-inspection.ts', 'host inspection'],
]);

/** Files whose `minor` comparisons name no protocol, and why. */
const RAW_MINOR_COMPARISONS = new Map<string, string>([
  ['packages/daemon/test/sessions/transcript/pages.test.ts', 'a loop over agent release patches'],
]);

describe('version readers', () => {
  it('normalises every reader that feeds a gate', () => {
    const wrong = productSource.flatMap((file) => {
      const text = read(file);
      return [
        ...text.matchAll(/versionResponseSchema\.(?:safe)?[pP]arse\(|api<VersionResponse>\(/g),
      ]
        .filter(
          (match) =>
            !text.slice(Math.max(0, match.index - 80), match.index).includes('readPeerVersion('),
        )
        .filter(() => !RAW_READERS.has(file))
        .map((match) => `${file}:${lineOf(text, match.index)}`);
    });
    expect(wrong).toEqual([]);
  });

  it('reviews every parse of a schema that embeds the version response', () => {
    const embedding = ['controlResponseSchema', 'hostInspectionSchema'];
    const found = productSource.filter(
      (file) =>
        !file.startsWith('packages/shared/src/api/') &&
        embedding.some((name) => new RegExp(`${name}\\.(?:safe)?[pP]arse\\(`).test(read(file))),
    );
    expect(found.filter((file) => !EMBEDDED_READERS.has(file))).toEqual([]);
  });

  it('compares no raw minor with an official floor of 37 or above', () => {
    // Every comparison operator, with the minor on either side, in product source, tests,
    // browser fixtures and scripts (D13).
    const op = '(?:===|!==|==|!=|<=|>=|<|>)';
    const minorFirst = new RegExp(`\\bminor\\s*${op}\\s*\\d+(?![\\d.])`, 'g');
    const literalFirst = new RegExp(
      `(?<![\\w.])\\d+\\s*${op}\\s*(?:[\\w$]+(?:\\?\\.|!\\.|\\.))*minor\\b`,
      'g',
    );
    const scanned = allSource.filter(
      (file) =>
        file !== 'packages/shared/src/protocol.ts' &&
        !file.startsWith('packages/shared/src/fork/') &&
        !legacy(file) &&
        !RAW_MINOR_COMPARISONS.has(file),
    );
    const wrong = [
      ...[...sites(scanned, minorFirst), ...sites(scanned, literalFirst)].filter(
        ({ text }) => Number(/\d+/.exec(text)![0]) >= FORK_LEGACY.failSafeFrom,
      ),
      ...sites(allSource, /atLeast\([^,()]+,\s*28,\s*(\d+)\)/g).filter(
        ({ text }) => Number(/(\d+)\)$/.exec(text)![1]) >= FORK_LEGACY.failSafeFrom,
      ),
    ];
    expect(wrong.map(where)).toEqual([]);
  });
});

/**
 * Version producers allowed to use `PROTOCOL_VERSION` directly: identity checks and displays,
 * and official tests whose version feeds majors or identity only (Appendix C).
 */
const PRODUCERS = new Map<string, string>([
  [
    'packages/cli/src/lib/installation/component-versions.ts',
    'inventory display, the fork counter beside it',
  ],
  ['packages/daemon/src/updates/checkpoints/adoption.ts', 'exact identity of an adoption'],
  ['packages/desktop/src/main.ts', 'desktop-install.json keeps application only (D9)'],
  ['packages/shared/test/control/update-authority.test.ts', 'identity'],
  ['packages/shared/test/helpers/host-update.ts', 'identity'],
  ['packages/daemon/test/updates/checkpoints/adoption.test.ts', 'identity'],
  ['packages/shared/test/helpers/version.ts', 'the helper'],
  // Official tests, byte-identical to upstream, whose version feeds majors, identity, official
  // floors of 26 or below, or a normalising reader.
  ['packages/cli/test/cli/updates.test.ts', 'majors and 25.x floors'],
  ['packages/cli/test/cli/puddlang-connection.test.ts', 'minor 0, a major check'],
  ['packages/cli/test/installation/host/purge.test.ts', 'the 25.20 floor'],
  ['packages/cli/test/installation/host/restore.test.ts', 'the 25.18 floor'],
  ['packages/connector/test/maintenance/bridge.test.ts', 'majors and maintenance floors'],
  ['packages/connector/test/participation.test.ts', 'identity'],
  ['packages/daemon/test/host/removal/cli-process.test.ts', 'the 25.19 floor'],
  ['packages/daemon/test/host/removal/purge-cli-process.test.ts', 'the 25.20 floor'],
  ['packages/daemon/test/security/host-control.test.ts', 'identity'],
  ['packages/daemon/test/security/remote/maintenance.test.ts', 'majors and maintenance floors'],
  ['packages/daemon/test/updates/continuity/historical-first-upgrade.test.ts', 'identity'],
  ['packages/daemon/test/updates/maintenance/daemon.test.ts', 'identity'],
  ['packages/daemon/test/updates/worker/daemon/execute.test.ts', 'identity'],
  ['packages/shared/test/host-maintenance.test.ts', 'majors and maintenance floors'],
  ['packages/web/e2e/mobile-settings.test.ts', 'read through readPeerVersion'],
  ['packages/web/e2e/notification-navigation.test.ts', 'read through readPeerVersion'],
  ['packages/web/test/remote/push-notifications.test.ts', 'read through readPeerVersion'],
  ['packages/web/test/terminal/parked-view-entry.tsx', 'a major 26 host, below every floor'],
]);

describe('version producers', () => {
  it('builds no peer from PROTOCOL_VERSION or a bare minor outside the helper', () => {
    const producers = [
      ...testSource,
      ...productSource.filter(
        (file) => file.startsWith('packages/web/src/dev/') || PRODUCERS.has(file),
      ),
      ...productSource.filter((file) => /\/(?:http\/routes\/version|daemon)\.ts$/.test(file)),
    ];
    const wrong = sites(
      producers.filter((file) => !PRODUCERS.has(file) && !legacy(file)),
      /protocol:[^,;\n]*\bPROTOCOL_VERSION\b(?!\.)|\.\.\.PROTOCOL_VERSION\b|major:\s*PROTOCOL_VERSION\.major,\s*minor:\s*\d+|setQueryData\(\s*\[\s*['"]version['"]/g,
    );
    expect(wrong.map(where)).toEqual([]);
  });
});
