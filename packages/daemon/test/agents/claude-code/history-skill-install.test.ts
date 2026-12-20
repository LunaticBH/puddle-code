import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Account } from '@puddle/shared';
import { loginFingerprint } from '../../../src/agents/accounts/login-watch.js';
import type { HistorySkillContext, HistorySkillState } from '../../../src/agents/adapter.js';
import { defaultAdapters } from '../../../src/agents/defaults.js';
import { AdapterRegistry } from '../../../src/agents/registry.js';
import {
  HISTORY_SKILL_FILE_MAX_BYTES,
  HISTORY_SKILL_LEDGER,
  HISTORY_SKILL_MAX_FILES,
  HISTORY_SKILL_STAGING,
  reconcileClaudeHistorySkill,
} from '../../../src/agents/claude-code/history-skill.js';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import {
  HISTORY_SKILL_FILES,
  HISTORY_SKILL_LAUNCHER,
  HISTORY_SKILL_NAME,
} from '../../../src/agents/claude-code/skills/puddle-history-assets.js';
import {
  recordingIo,
  treeContents,
  treeSnapshot,
  type IoCall,
  type RecordingIoOptions,
} from '../../helpers/history-skill-io.js';
import { linkDirectory } from '../../helpers/links.js';

/**
 * Claude's history skill installer (memory and history M14a, SPEC §5,
 * "History skill"): Puddle's `puddle-history` copy in each Puddle-owned
 * Claude account, its ledger, the recorded swaps through the staging folder
 * outside `skills/` and their recovery. Every folder here is a fake account
 * folder in a private temporary home. No real Claude runs.
 */

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const SHIPPED = Object.fromEntries(HISTORY_SKILL_FILES.map((file) => [file.name, file.sha256]));
const OLD = { 'SKILL.md': sha256('old skill'), 'search.mjs': sha256('old search') };
const OLD_TEXTS = { 'SKILL.md': 'old skill', 'search.mjs': 'old search' };
const SHIPPED_TEXTS = Object.fromEntries(HISTORY_SKILL_FILES.map((f) => [f.name, f.text]));

let root: string;
let config: string;
let skills: string;
let copy: string;
let staging: string;
let ledgerFile: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'puddle-history-skill-'));
  config = join(root, 'account');
  mkdirSync(config, { mode: 0o700 });
  skills = join(config, 'skills');
  copy = join(skills, HISTORY_SKILL_NAME);
  staging = join(config, HISTORY_SKILL_STAGING);
  ledgerFile = join(config, HISTORY_SKILL_LEDGER);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Writes a copy. A name `bin/x` goes into the folder `bin`, the launcher with mode 0o700 (F3). */
function writeCopy(texts: Record<string, string>, folder = copy): void {
  mkdirSync(folder, { recursive: true });
  for (const [name, text] of Object.entries(texts)) {
    const path = join(folder, ...name.split('/'));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text, { mode: name === HISTORY_SKILL_LAUNCHER ? 0o700 : 0o600 });
  }
}

function writeLedger(entry: unknown, extra: Record<string, unknown> = {}): void {
  const skillsEntry = entry === undefined ? {} : { [HISTORY_SKILL_NAME]: entry };
  writeFileSync(
    ledgerFile,
    `${JSON.stringify({ version: 1, skills: skillsEntry, ...extra }, null, 2)}\n`,
  );
}

function ledger(): { version: number; skills: Record<string, unknown> } {
  return JSON.parse(readFileSync(ledgerFile, 'utf8')) as {
    version: number;
    skills: Record<string, unknown>;
  };
}

/** Every file of a copy by name, one `bin/` level included as `bin/<name>`. */
function folderTexts(folder: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    if (lstatSync(path).isDirectory())
      for (const inner of readdirSync(path))
        out[`${name}/${inner}`] = readFileSync(join(path, inner), 'utf8');
    else out[name] = readFileSync(path, 'utf8');
  }
  return out;
}

async function run(
  enabled: boolean,
  options: RecordingIoOptions & { beforeLaunch?: boolean; sharedDir?: string | null } = {},
  inspect = false,
) {
  const recorder = recordingIo(options);
  const context: HistorySkillContext = {
    inspect,
    sharedDir: options.sharedDir ?? null,
    beforeLaunch: options.beforeLaunch === true,
  };
  const outcome = await reconcileClaudeHistorySkill(config, enabled, context, recorder.io);
  return { outcome, recorder, calls: recorder.calls };
}

/** The tree without the ledger, which a swap that went back may have rewritten. */
const withoutLedger = (tree: Record<string, string>) =>
  Object.fromEntries(Object.entries(tree).filter(([path]) => path !== HISTORY_SKILL_LEDGER));
const mutatingCalls = (calls: IoCall[]) => calls.filter((call) => call.mutating);
const pauses = (calls: IoCall[]) => calls.filter((call) => call.op === 'pause');

/** Runs once and asserts the whole account folder is byte-identical after it. */
async function untouched(enabled: boolean, expected: HistorySkillState) {
  const before = treeSnapshot(root);
  const { outcome } = await run(enabled);
  expect(outcome.state).toBe(expected);
  expect(treeSnapshot(root)).toEqual(before);
  return outcome;
}

describe('the shipped files and the declaration', () => {
  it('ships at most 16 files of at most 256 KiB whose digests and names the ledger accepts', () => {
    expect(HISTORY_SKILL_FILES.length).toBeLessThanOrEqual(HISTORY_SKILL_MAX_FILES);
    for (const file of HISTORY_SKILL_FILES) {
      expect(file.sha256).toBe(sha256(Buffer.from(file.text, 'utf8')));
      expect(Buffer.byteLength(file.text)).toBeLessThanOrEqual(HISTORY_SKILL_FILE_MAX_BYTES);
      expect(file.name).toMatch(/^(?:bin\/)?[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
      expect(file.name).not.toContain('..');
    }
  });

  it('makes Claude the only default adapter that declares the skill and has the hook', () => {
    expect(claudeCode.declaresHistorySkill).toBe(true);
    expect(typeof claudeCode.reconcileHistorySkill).toBe('function');
    for (const adapter of defaultAdapters) {
      if (adapter.id === 'claude-code') continue;
      expect(adapter.declaresHistorySkill, adapter.id).toBeUndefined();
      expect(adapter.reconcileHistorySkill, adapter.id).toBeUndefined();
    }
    // The expression daemon.ts gives M12a's grant store.
    const adapters = new AdapterRegistry(defaultAdapters);
    const declares = (id: string) =>
      adapters.has(id) && adapters.get(id).declaresHistorySkill === true;
    expect(declares('claude-code')).toBe(true);
    for (const adapter of defaultAdapters)
      if (adapter.id !== 'claude-code') expect(declares(adapter.id), adapter.id).toBe(false);
    expect(declares('not-an-agent')).toBe(false);
  });
});

describe('the decision table, apply mode', () => {
  it('row 1: refuses an unreadable ledger and writes nothing, on and off', async () => {
    const cases: Array<[string, () => void]> = [
      ['corrupt JSON', () => writeFileSync(ledgerFile, '{ not json')],
      ['over 64 KiB', () => writeFileSync(ledgerFile, ' '.repeat(64 * 1024 + 1))],
      ['a link', () => linkDirectory(join(root, 'elsewhere'), ledgerFile)],
      ['a folder', () => mkdirSync(ledgerFile)],
      ['version 2', () => writeFileSync(ledgerFile, JSON.stringify({ version: 2, skills: {} }))],
      ['a file name ../x', () => writeLedger({ files: { '../x': SHIPPED['SKILL.md'] } })],
      [
        'an aside name old-zz',
        () => writeLedger({ files: OLD, pending: { action: 'remove', aside: 'old-zz' } }),
      ],
      ['files null with no pending', () => writeLedger({ files: null })],
    ];
    for (const [name, make] of cases) {
      for (const enabled of [true, false]) {
        rmSync(config, { recursive: true, force: true });
        mkdirSync(config);
        mkdirSync(join(root, 'elsewhere'), { recursive: true });
        make();
        const before = treeSnapshot(root);
        const { outcome, calls } = await run(enabled);
        expect(outcome.state, name).toBe('ledger_unreadable');
        expect(mutatingCalls(calls), name).toEqual([]);
        expect(treeSnapshot(root), name).toEqual(before);
      }
    }
  });

  describe('row 2: a link or junction', () => {
    let target: string;
    beforeEach(() => {
      target = join(root, 'owner-folder');
      writeCopy({ 'mine.md': 'the owner own folder' }, target);
    });

    for (const at of ['skills', 'copy'] as const) {
      for (const withEntry of [false, true]) {
        it(`at ${at === 'skills' ? 'skills/' : 'the copy'} ${withEntry ? 'with' : 'without'} an entry is refused and nothing is written`, async () => {
          if (at === 'skills') linkDirectory(target, skills);
          else {
            mkdirSync(skills);
            linkDirectory(target, copy);
          }
          if (withEntry) writeLedger({ files: OLD });
          for (const enabled of [true, false]) {
            const before = treeSnapshot(root);
            const { calls, outcome } = await run(enabled);
            expect(outcome.state).toBe('link_refused');
            expect(mutatingCalls(calls)).toEqual([]);
            expect(treeSnapshot(root)).toEqual(before);
          }
        });
      }
    }

    it('at the staging folder refuses an install and writes nothing', async () => {
      linkDirectory(target, staging);
      const before = treeSnapshot(root);
      const { outcome, calls } = await run(true);
      expect(outcome.state).toBe('link_refused');
      expect(mutatingCalls(calls)).toEqual([]);
      expect(treeSnapshot(root)).toEqual(before);
    });

    it('with a pending record is refused by recovery at each of the three names', async () => {
      for (const at of ['skills', 'copy', 'staging'] as const) {
        rmSync(config, { recursive: true, force: true });
        mkdirSync(config);
        if (at === 'skills') linkDirectory(target, skills);
        else if (at === 'copy') {
          mkdirSync(skills);
          linkDirectory(target, copy);
        } else linkDirectory(target, staging);
        writeLedger({
          files: OLD,
          pending: { action: 'remove', aside: 'old-000000000001' },
        });
        const before = treeSnapshot(root);
        const { outcome, calls } = await run(true);
        expect(outcome.state, at).toBe('link_refused');
        expect(mutatingCalls(calls), at).toEqual([]);
        expect(treeSnapshot(root), at).toEqual(before);
      }
    });
  });

  it('row 3: skills/ that is not a folder is blocked', async () => {
    writeFileSync(skills, 'a file');
    await untouched(true, 'blocked');
    writeLedger({ files: OLD });
    await untouched(false, 'blocked');
  });

  it("row 4: the owner's own copy with no entry is never touched, even with the shipped bytes", async () => {
    writeCopy(SHIPPED_TEXTS);
    await untouched(true, 'owner_skill');
    await untouched(false, 'owner_skill');
    rmSync(copy, { recursive: true });
    writeFileSync(copy, 'a file of that name');
    await untouched(true, 'owner_skill');
  });

  it('row 5: installs into a fresh account', async () => {
    const { outcome } = await run(true);
    expect(outcome).toEqual({ state: 'installed', shared: 'off', logDetail: null });
    expect(folderTexts(copy)).toEqual(SHIPPED_TEXTS);
    expect(readFileSync(ledgerFile, 'utf8')).toBe(
      `${JSON.stringify({ version: 1, skills: { [HISTORY_SKILL_NAME]: { files: SHIPPED } } }, null, 2)}\n`,
    );
    expect(existsSync(staging)).toBe(false);
  });

  it('row 6: off with nothing there does nothing', async () => {
    const before = treeSnapshot(root);
    const { outcome, calls } = await run(false);
    expect(outcome.state).toBe('off');
    expect(mutatingCalls(calls)).toEqual([]);
    expect(treeSnapshot(root)).toEqual(before);
  });

  it('row 7: a copy the owner deleted while the setting is on comes back', async () => {
    await run(true);
    rmSync(copy, { recursive: true });
    const { outcome } = await run(true);
    expect(outcome.state).toBe('installed');
    expect(folderTexts(copy)).toEqual(SHIPPED_TEXTS);
    expect(ledger().skills[HISTORY_SKILL_NAME]).toEqual({ files: SHIPPED });
  });

  it('row 8: an entry with no copy is dropped when the setting is off', async () => {
    writeLedger({ files: OLD }, { other: { kept: true } });
    const { outcome } = await run(false);
    expect(outcome.state).toBe('off');
    expect(ledger()).toEqual({ version: 1, skills: {}, other: { kept: true } });
    expect(existsSync(staging)).toBe(false);
  });

  it('row 9: a file where the copy was is edited and kept with its entry', async () => {
    mkdirSync(skills);
    writeFileSync(copy, 'a file');
    writeLedger({ files: OLD });
    await untouched(true, 'edited');
    await untouched(false, 'edited');
  });

  it('row 11: updates an unchanged old copy and leaves no aside', async () => {
    writeCopy(OLD_TEXTS);
    writeLedger({ files: OLD });
    const { outcome } = await run(true);
    expect(outcome.state).toBe('installed');
    expect(folderTexts(copy)).toEqual(SHIPPED_TEXTS);
    expect(ledger().skills[HISTORY_SKILL_NAME]).toEqual({ files: SHIPPED });
    expect(existsSync(staging)).toBe(false);
  });

  it('row 13: removes an unchanged copy when the setting is off and keeps skills/ and the ledger', async () => {
    writeCopy(OLD_TEXTS);
    writeLedger({ files: OLD });
    const { outcome } = await run(false);
    expect(outcome.state).toBe('off');
    expect(existsSync(copy)).toBe(false);
    expect(existsSync(skills)).toBe(true);
    expect(ledger()).toEqual({ version: 1, skills: {} });
    expect(existsSync(staging)).toBe(false);
  });

  describe('rows 12 and 14: an edited copy is left byte for byte with its entry', () => {
    const edits: Array<[string, () => void]> = [
      ['an extra file', () => writeFileSync(join(copy, 'notes.md'), 'mine')],
      ['an extra empty subfolder', () => mkdirSync(join(copy, 'more'))],
      ['a missing file', () => rmSync(join(copy, 'search.mjs'))],
      ['one changed byte', () => writeFileSync(join(copy, 'SKILL.md'), 'old skilL')],
      [
        'a recorded file replaced by a link',
        () => {
          rmSync(join(copy, 'SKILL.md'));
          const target = join(root, 'link-target');
          mkdirSync(target, { recursive: true });
          linkDirectory(target, join(copy, 'SKILL.md'));
        },
      ],
      [
        'a file over 256 KiB',
        () => writeFileSync(join(copy, 'SKILL.md'), Buffer.alloc(256 * 1024 + 1, 0x61)),
      ],
    ];
    for (const [name, edit] of edits) {
      it(name, async () => {
        writeCopy(OLD_TEXTS);
        writeLedger({ files: OLD });
        edit();
        await untouched(true, 'edited');
        await untouched(false, 'edited');
        expect(ledger().skills[HISTORY_SKILL_NAME]).toEqual({ files: OLD });
      });
    }
  });
});

describe('the common path before a launch', () => {
  it('reads the ledger and lstats two names, writes nothing and hashes nothing', async () => {
    await run(true);
    const size = readFileSync(ledgerFile).length;
    const { outcome, calls } = await run(true, { beforeLaunch: true });
    expect(outcome.state).toBe('installed');
    expect(calls.filter((c) => c.op !== 'read-result').map((c) => [c.op, c.path])).toEqual([
      ['lstat', ledgerFile],
      ['open', ledgerFile],
      ['stat', ledgerFile],
      ['read', ledgerFile],
      ['read', ledgerFile],
      ['close', ledgerFile],
      ['lstat', skills],
      ['lstat', copy],
    ]);
    expect(calls.filter((c) => c.op === 'read-result').map((c) => c.value)).toEqual([size, 0]);
    expect(mutatingCalls(calls)).toEqual([]);
  });

  it('makes three calls with the setting off and no ledger, two with no skills/', async () => {
    mkdirSync(skills);
    let { calls } = await run(false, { beforeLaunch: true });
    expect(calls.map((c) => [c.op, c.path])).toEqual([
      ['lstat', ledgerFile],
      ['lstat', skills],
      ['lstat', copy],
    ]);
    rmSync(skills, { recursive: true });
    ({ calls } = await run(false, { beforeLaunch: true }));
    expect(calls.map((c) => [c.op, c.path])).toEqual([
      ['lstat', ledgerFile],
      ['lstat', skills],
    ]);
  });

  it('measures the common path (no time asserted)', async () => {
    await run(true);
    const times: number[] = [];
    for (let n = 0; n < 200; n++) {
      const start = performance.now();
      const outcome = await reconcileClaudeHistorySkill(config, true, {
        inspect: false,
        sharedDir: null,
        beforeLaunch: true,
      });
      times.push(performance.now() - start);
      expect(outcome.state).toBe('installed');
    }
    times.sort((a, b) => a - b);
    const median = times[100]!;
    const p95 = times[189]!;
    process.stdout.write(
      `history skill common path (${process.platform}): median ${median.toFixed(3)} ms, p95 ${p95.toFixed(3)} ms\n`,
    );
  });
});

describe('a busy rename on Windows', () => {
  const busyOn = (match: (call: IoCall) => boolean) => (call: IoCall) =>
    call.op === 'rename' && match(call) ? 'EPERM' : null;
  const setAside = (call: IoCall) => call.path.startsWith(`${copy} -> `);
  const intoPlace = (call: IoCall) => call.path.endsWith(` -> ${copy}`);

  const cases = [
    {
      name: 'the update set-aside',
      prepare: () => {
        writeCopy(OLD_TEXTS);
        writeLedger({ files: OLD });
      },
      enabled: true,
      match: setAside,
      due: 'install_due' as const,
      after: () => expect(folderTexts(copy)).toEqual(OLD_TEXTS),
      done: () => expect(folderTexts(copy)).toEqual(SHIPPED_TEXTS),
      final: 'installed' as const,
    },
    {
      name: 'the removal set-aside',
      prepare: () => {
        writeCopy(OLD_TEXTS);
        writeLedger({ files: OLD });
      },
      enabled: false,
      match: setAside,
      due: 'removal_due' as const,
      after: () => expect(folderTexts(copy)).toEqual(OLD_TEXTS),
      done: () => expect(existsSync(copy)).toBe(false),
      final: 'off' as const,
    },
    {
      name: 'the install rename into place',
      // skills/ is made when missing and never removed, so it exists here first.
      prepare: () => mkdirSync(skills),
      enabled: true,
      match: intoPlace,
      due: 'install_due' as const,
      after: () => expect(existsSync(copy)).toBe(false),
      done: () => expect(folderTexts(copy)).toEqual(SHIPPED_TEXTS),
      final: 'installed' as const,
    },
  ];

  for (const c of cases) {
    it(`${c.name}: tries three times 50 ms apart, then leaves it due`, async () => {
      c.prepare();
      const before = withoutLedger(treeContents(config));
      const { outcome, calls } = await run(c.enabled, {
        platform: 'win32',
        fault: busyOn(c.match),
      });
      expect(outcome.state).toBe(c.due);
      expect(pauses(calls).map((p) => p.value)).toEqual([50, 50]);
      c.after();
      expect(withoutLedger(treeContents(config))).toEqual(before);
      expect(existsSync(staging)).toBe(false);
      expect(existsSync(ledgerFile) ? JSON.stringify(ledger()) : '').not.toContain('pending');
      const again = await run(c.enabled, { platform: 'win32' });
      expect(again.outcome.state).toBe(c.final);
      c.done();
    });

    it(`${c.name}: before a launch tries once with no pause (T23)`, async () => {
      c.prepare();
      const before = withoutLedger(treeContents(config));
      const { outcome, calls } = await run(c.enabled, {
        platform: 'win32',
        fault: busyOn(c.match),
        beforeLaunch: true,
      });
      expect(outcome.state).toBe(c.due);
      expect(calls.filter((call) => call.op === 'rename' && c.match(call))).toHaveLength(1);
      expect(pauses(calls)).toEqual([]);
      c.after();
      expect(withoutLedger(treeContents(config))).toEqual(before);
      expect(existsSync(staging)).toBe(false);
      expect(existsSync(ledgerFile) ? JSON.stringify(ledger()) : '').not.toContain('pending');
    });
  }

  it('a held ledger before a launch fails after one try and no pause, its temporary file removed', async () => {
    let refused = 0;
    const fault = (call: IoCall) =>
      call.op === 'rename' && call.path.endsWith(` -> ${ledgerFile}`) && refused++ === 0
        ? 'EPERM'
        : null;
    const { outcome, calls } = await run(true, { platform: 'win32', fault, beforeLaunch: true });
    expect(outcome.state).toBe('failed');
    expect(calls.filter((c) => c.op === 'rename')).toHaveLength(1);
    expect(pauses(calls)).toEqual([]);
    expect(existsSync(staging)).toBe(false);
    expect(existsSync(ledgerFile)).toBe(false);
  });

  it('a held ledger outside a launch succeeds on the second try after one pause', async () => {
    let refused = 0;
    const fault = (call: IoCall) =>
      call.op === 'rename' && call.path.endsWith(` -> ${ledgerFile}`) && refused++ === 0
        ? 'EPERM'
        : null;
    const { outcome, calls } = await run(true, { platform: 'win32', fault });
    expect(outcome.state).toBe('installed');
    expect(pauses(calls).map((p) => p.value)).toEqual([50]);
    expect(folderTexts(copy)).toEqual(SHIPPED_TEXTS);
  });

  it("a folder that appears under the copy's name during the install is the owner's", async () => {
    const fault = (call: IoCall) => {
      if (call.op !== 'rename' || !call.path.endsWith(` -> ${copy}`)) return null;
      writeCopy({ 'theirs.md': 'made meanwhile' });
      return 'EPERM';
    };
    const { outcome } = await run(true, { platform: 'win32', fault });
    expect(outcome.state).toBe('owner_skill');
    expect(folderTexts(copy)).toEqual({ 'theirs.md': 'made meanwhile' });
    expect(existsSync(staging)).toBe(false);
    expect(ledger().skills[HISTORY_SKILL_NAME]).toBeUndefined();
  });
});

describe('crash recovery at every step of every swap', () => {
  const swaps = [
    {
      name: 'install',
      prepare: () => {},
      enabled: true,
      final: 'installed' as const,
      check: () => expect(folderTexts(copy)).toEqual(SHIPPED_TEXTS),
    },
    {
      name: 'update',
      prepare: () => {
        writeCopy(OLD_TEXTS);
        writeLedger({ files: OLD });
      },
      enabled: true,
      final: 'installed' as const,
      check: () => expect(folderTexts(copy)).toEqual(SHIPPED_TEXTS),
    },
    {
      name: 'removal',
      prepare: () => {
        writeCopy(OLD_TEXTS);
        writeLedger({ files: OLD });
      },
      enabled: false,
      final: 'off' as const,
      check: () => expect(existsSync(copy)).toBe(false),
    },
  ];

  for (const swap of swaps) {
    it(`${swap.name}: every crash point settles at the next run`, async () => {
      const plant = () => {
        mkdirSync(staging, { recursive: true });
        writeFileSync(join(staging, 'owner-note.txt'), 'not Puddle');
      };
      swap.prepare();
      plant();
      const clean = await run(swap.enabled);
      expect(clean.outcome.state).toBe(swap.final);
      const steps = clean.recorder.mutations();
      const expected = treeContents(config);
      expect(steps).toBeGreaterThan(4);
      for (let crashAt = 1; crashAt <= steps; crashAt++) {
        rmSync(config, { recursive: true, force: true });
        mkdirSync(config);
        swap.prepare();
        plant();
        const crashed = await run(swap.enabled, { crashAt });
        expect(crashed.recorder.crashed(), `crash at ${crashAt}`).toBe(true);
        const after = await run(swap.enabled);
        expect(after.outcome.state, `crash at ${crashAt}`).toBe(swap.final);
        swap.check();
        expect(treeContents(config), `crash at ${crashAt}`).toEqual(expected);
        expect(readFileSync(join(staging, 'owner-note.txt'), 'utf8')).toBe('not Puddle');
      }
    });
  }
});

describe('the recovery table', () => {
  const S = 'new-000000000aaa';
  const A = 'old-000000000bbb';
  const stagingCopy = () => join(staging, S);
  const aside = () => join(staging, A);

  it('install, copy landed: records the files and removes the staging copy', async () => {
    writeCopy(SHIPPED_TEXTS);
    mkdirSync(stagingCopy(), { recursive: true });
    writeLedger({ files: null, pending: { action: 'install', files: SHIPPED, staging: S } });
    const { outcome } = await run(true);
    expect(outcome.state).toBe('installed');
    expect(ledger().skills[HISTORY_SKILL_NAME]).toEqual({ files: SHIPPED });
    expect(existsSync(staging)).toBe(false);
  });

  it('install, anything else: removes the staging copy and deletes a files-null entry', async () => {
    writeCopy(SHIPPED_TEXTS, stagingCopy());
    writeLedger({ files: null, pending: { action: 'install', files: SHIPPED, staging: S } });
    const { outcome } = await run(false);
    expect(outcome.state).toBe('off');
    expect(ledger().skills[HISTORY_SKILL_NAME]).toBeUndefined();
    expect(existsSync(staging)).toBe(false);
  });

  it('a pending record with the staging folder gone is settled, not failed', async () => {
    writeLedger({ files: OLD, pending: { action: 'remove', aside: A } });
    const { outcome } = await run(false);
    expect(outcome.state).toBe('off');
    expect(ledger().skills[HISTORY_SKILL_NAME]).toBeUndefined();
  });

  const update = { action: 'update', files: SHIPPED, staging: S, aside: A };

  it('update, aside present and no copy: puts the aside back, then updates', async () => {
    writeCopy(OLD_TEXTS, aside());
    writeCopy(SHIPPED_TEXTS, stagingCopy());
    mkdirSync(skills, { recursive: true });
    writeLedger({ files: OLD, pending: update });
    const { outcome, calls } = await run(false);
    expect(calls.some((c) => c.op === 'rename' && c.path === `${aside()} -> ${copy}`)).toBe(true);
    // Off: the copy put back is Puddle's unchanged old copy, so it is removed.
    expect(outcome.state).toBe('off');
    expect(existsSync(copy)).toBe(false);
    expect(existsSync(staging)).toBe(false);
  });

  it('update, aside present and the new copy landed: finishes it', async () => {
    writeCopy(OLD_TEXTS, aside());
    writeCopy(SHIPPED_TEXTS);
    writeLedger({ files: OLD, pending: update });
    const { outcome } = await run(true);
    expect(outcome.state).toBe('installed');
    expect(folderTexts(copy)).toEqual(SHIPPED_TEXTS);
    expect(ledger().skills[HISTORY_SKILL_NAME]).toEqual({ files: SHIPPED });
    expect(existsSync(staging)).toBe(false);
  });

  it("update, another copy and Puddle's unchanged aside: the copy becomes the owner's", async () => {
    writeCopy(OLD_TEXTS, aside());
    writeCopy(SHIPPED_TEXTS, stagingCopy());
    writeCopy({ 'theirs.md': 'the owner made this' });
    writeLedger({ files: OLD, pending: update });
    const { outcome } = await run(true);
    expect(outcome.state).toBe('owner_skill');
    expect(folderTexts(copy)).toEqual({ 'theirs.md': 'the owner made this' });
    expect(ledger().skills[HISTORY_SKILL_NAME]).toBeUndefined();
    expect(existsSync(staging)).toBe(false);
  });

  it('update, aside absent: drops the staging copy and the pending record', async () => {
    writeCopy(OLD_TEXTS);
    writeCopy(SHIPPED_TEXTS, stagingCopy());
    writeLedger({ files: OLD, pending: update });
    const { outcome } = await run(true);
    expect(outcome.state).toBe('installed');
    expect(folderTexts(copy)).toEqual(SHIPPED_TEXTS);
    expect(existsSync(staging)).toBe(false);
  });

  it('update verified: removes the aside', async () => {
    writeCopy(SHIPPED_TEXTS);
    writeCopy({ 'half.md': 'partly removed' }, aside());
    writeLedger({ files: SHIPPED, pending: { action: 'update', aside: A, verified: true } });
    const { outcome } = await run(true);
    expect(outcome.state).toBe('installed');
    expect(ledger().skills[HISTORY_SKILL_NAME]).toEqual({ files: SHIPPED });
    expect(existsSync(staging)).toBe(false);
  });

  it('remove, aside present and no copy: puts it back, then removes it again while off', async () => {
    writeCopy(OLD_TEXTS, aside());
    mkdirSync(skills);
    writeLedger({ files: OLD, pending: { action: 'remove', aside: A } });
    const { outcome } = await run(true);
    // On: the copy is back, then updated by the decision table.
    expect(outcome.state).toBe('installed');
    expect(folderTexts(copy)).toEqual(SHIPPED_TEXTS);
  });

  it("remove, another copy and Puddle's unchanged aside: the copy becomes the owner's", async () => {
    writeCopy(OLD_TEXTS, aside());
    writeCopy({ 'theirs.md': 'the owner made this' });
    writeLedger({ files: OLD, pending: { action: 'remove', aside: A } });
    const { outcome } = await run(false);
    expect(outcome.state).toBe('owner_skill');
    expect(folderTexts(copy)).toEqual({ 'theirs.md': 'the owner made this' });
    expect(ledger().skills[HISTORY_SKILL_NAME]).toBeUndefined();
  });

  it('remove, aside absent: drops the pending record', async () => {
    writeCopy(OLD_TEXTS);
    writeLedger({ files: OLD, pending: { action: 'remove', aside: A } });
    const { outcome } = await run(true);
    expect(outcome.state).toBe('installed');
  });

  it('remove verified: removes the aside and deletes the entry', async () => {
    writeCopy({ 'half.md': 'partly removed' }, aside());
    writeLedger({ files: null, pending: { action: 'remove', aside: A, verified: true } });
    const { outcome } = await run(false);
    expect(outcome.state).toBe('off');
    expect(ledger().skills[HISTORY_SKILL_NAME]).toBeUndefined();
    expect(existsSync(staging)).toBe(false);
  });

  for (const action of ['update', 'remove'] as const) {
    it(`${action}, both copies with a changed aside: stays failed and touches nothing (T24)`, async () => {
      writeCopy({ ...OLD_TEXTS, 'notes.md': 'edited aside' }, aside());
      writeCopy({ 'theirs.md': 'the owner made this' });
      const pending = action === 'update' ? update : { action: 'remove', aside: A };
      writeLedger({ files: OLD, pending });
      const before = treeSnapshot(root);
      const first = await run(true);
      const second = await run(true);
      for (const { outcome } of [first, second]) {
        expect(outcome.state).toBe('failed');
        expect(outcome.logDetail).toBe('skills/puddle-history and the set-aside copy both exist');
      }
      expect(treeSnapshot(root)).toEqual(before);
      expect((await run(true, {}, true)).outcome.state).toBe('install_due');
      expect((await run(false, {}, true)).outcome.state).toBe('removal_due');
    });
  }

  it('a failed removal of a staging copy keeps pending, and the next run finishes it', async () => {
    const fault = (call: IoCall) =>
      call.op === 'rm' && call.path.includes(`${HISTORY_SKILL_STAGING}`) && /new-/.test(call.path)
        ? 'EBUSY'
        : null;
    const busy = (call: IoCall) =>
      call.op === 'rename' && call.path.endsWith(` -> ${copy}`) ? 'EPERM' : null;
    const first = await run(true, {
      platform: 'win32',
      beforeLaunch: true,
      fault: (call) => busy(call) ?? fault(call),
    });
    expect(first.outcome.state).toBe('failed');
    expect(JSON.stringify(ledger())).toContain('"pending"');
    const second = await run(true);
    expect(second.outcome.state).toBe('installed');
    expect(existsSync(staging)).toBe(false);
  });
});

describe("Claude's own folders inside skills/", () => {
  it('never opens, moves or writes synced/ or .trash/ during an install, an update and a removal', async () => {
    writeCopy({ 'SKILL.md': 'synced skill' }, join(skills, 'synced', 'a'));
    writeCopy({ 'SKILL.md': 'trashed skill' }, join(skills, '.trash', 'b'));
    const own = () => ({
      synced: treeSnapshot(join(skills, 'synced')),
      trash: treeSnapshot(join(skills, '.trash')),
    });
    const before = own();
    const all: IoCall[] = [];
    all.push(...(await run(true)).calls);
    rmSync(copy, { recursive: true });
    writeCopy(OLD_TEXTS);
    writeLedger({ files: OLD });
    all.push(...(await run(true)).calls);
    all.push(...(await run(false)).calls);
    expect(existsSync(copy)).toBe(false);
    expect(own()).toEqual(before);
    expect(all.filter((c) => /synced|\.trash/.test(c.path))).toEqual([]);
  });
});

describe('inspect mode (T1)', () => {
  const states: Array<[string, boolean, HistorySkillState, () => void]> = [
    ['an unreadable ledger', true, 'ledger_unreadable', () => writeFileSync(ledgerFile, 'x')],
    [
      'a linked skills/',
      true,
      'link_refused',
      () => linkDirectory(join(root, 'elsewhere'), skills),
    ],
    [
      'a linked staging folder',
      true,
      'link_refused',
      () => linkDirectory(join(root, 'elsewhere'), staging),
    ],
    ['a file at skills/', true, 'blocked', () => writeFileSync(skills, 'x')],
    ['a file at the staging folder', true, 'blocked', () => writeFileSync(staging, 'x')],
    [
      'a pending record, on',
      true,
      'install_due',
      () => writeLedger({ files: OLD, pending: { action: 'remove', aside: 'old-000000000001' } }),
    ],
    [
      'a pending record, off',
      false,
      'removal_due',
      () => writeLedger({ files: OLD, pending: { action: 'remove', aside: 'old-000000000001' } }),
    ],
    ["the owner's own copy", true, 'owner_skill', () => writeCopy(SHIPPED_TEXTS)],
    ['nothing, on', true, 'install_due', () => {}],
    ['an entry and no copy, on', true, 'install_due', () => writeLedger({ files: OLD })],
    ['nothing, off', false, 'off', () => {}],
    ['an entry and no copy, off', false, 'off', () => writeLedger({ files: OLD })],
    [
      'a file at the copy',
      true,
      'edited',
      () => {
        mkdirSync(skills);
        writeFileSync(copy, 'x');
        writeLedger({ files: OLD });
      },
    ],
    [
      'a changed copy',
      false,
      'edited',
      () => {
        writeCopy({ ...OLD_TEXTS, 'notes.md': 'mine' });
        writeLedger({ files: OLD });
      },
    ],
    [
      'the shipped copy',
      true,
      'installed',
      () => {
        writeCopy(SHIPPED_TEXTS);
        writeLedger({ files: SHIPPED });
      },
    ],
    [
      'an unchanged old copy, on',
      true,
      'install_due',
      () => {
        writeCopy(OLD_TEXTS);
        writeLedger({ files: OLD });
      },
    ],
    [
      'an unchanged copy, off',
      false,
      'removal_due',
      () => {
        writeCopy(OLD_TEXTS);
        writeLedger({ files: OLD });
      },
    ],
  ];

  for (const [name, enabled, expected, make] of states) {
    it(`${name} is ${expected}, and nothing changes`, async () => {
      mkdirSync(join(root, 'elsewhere'), { recursive: true });
      make();
      const before = treeSnapshot(root);
      const { outcome, calls } = await run(enabled, {}, true);
      expect(outcome).toEqual({ state: expected, shared: 'off', logDetail: null });
      expect(mutatingCalls(calls)).toEqual([]);
      expect(treeSnapshot(root)).toEqual(before);
    });
  }

  it('an unreadable recorded file is failed, never a positive claim', async () => {
    writeCopy(SHIPPED_TEXTS);
    writeLedger({ files: SHIPPED });
    const fault = (call: IoCall) =>
      call.op === 'open' && call.path === join(copy, 'SKILL.md') ? 'EACCES' : null;
    const { outcome, calls } = await run(true, { fault }, true);
    expect(outcome.state).toBe('failed');
    expect(mutatingCalls(calls)).toEqual([]);
  });

  describe('the shared check', () => {
    let shared: string;
    beforeEach(() => {
      shared = join(root, 'shared');
      mkdirSync(shared);
    });
    const sharedState = async (options: RecordingIoOptions = {}) =>
      (await run(true, { ...options, sharedDir: shared }, true)).outcome.shared;

    it('is a conflict for a folder, a file or a link at the shared name', async () => {
      writeCopy({ 'SKILL.md': 'shared' }, join(shared, 'skills', HISTORY_SKILL_NAME));
      expect(await sharedState()).toBe('conflict');
      rmSync(join(shared, 'skills', HISTORY_SKILL_NAME), { recursive: true });
      writeFileSync(join(shared, 'skills', HISTORY_SKILL_NAME), 'x');
      expect(await sharedState()).toBe('conflict');
      rmSync(join(shared, 'skills', HISTORY_SKILL_NAME));
      mkdirSync(join(root, 'elsewhere'));
      linkDirectory(join(root, 'elsewhere'), join(shared, 'skills', HISTORY_SKILL_NAME));
      expect(await sharedState()).toBe('conflict');
    });

    it('is clear when the name or the shared skills/ is absent', async () => {
      expect(await sharedState()).toBe('clear');
      mkdirSync(join(shared, 'skills'));
      expect(await sharedState()).toBe('clear');
    });

    it('fails for a link or a file at the shared skills/, and on an unreadable entry', async () => {
      mkdirSync(join(root, 'elsewhere'));
      linkDirectory(join(root, 'elsewhere'), join(shared, 'skills'));
      expect(await sharedState()).toBe('failed');
      rmSync(join(shared, 'skills'), { recursive: true, force: true });
      writeFileSync(join(shared, 'skills'), 'x');
      expect(await sharedState()).toBe('failed');
      rmSync(join(shared, 'skills'));
      mkdirSync(join(shared, 'skills'));
      const fault = (call: IoCall) =>
        call.op === 'lstat' && call.path === join(shared, 'skills', HISTORY_SKILL_NAME)
          ? 'EACCES'
          : null;
      expect(await sharedState({ fault })).toBe('failed');
    });

    it('is off with no shared folder given', async () => {
      expect((await run(true, {}, true)).outcome.shared).toBe('off');
    });
  });
});

describe('login evidence', () => {
  it('keeps the login fingerprint through an install, an update and a removal', async () => {
    writeFileSync(join(config, '.credentials.json'), '{"synthetic":true}');
    writeFileSync(join(config, '.claude.json'), '{"synthetic":true}');
    const account = { config_dir: config } as Account;
    const evidence = claudeCode.loginEvidence!(account);
    const before = await loginFingerprint(evidence);
    await run(true);
    expect(await loginFingerprint(evidence)).toBe(before);
    rmSync(copy, { recursive: true });
    writeCopy(OLD_TEXTS);
    writeLedger({ files: OLD });
    await run(true);
    expect(await loginFingerprint(evidence)).toBe(before);
    await run(false);
    expect(await loginFingerprint(evidence)).toBe(before);
  });
});

describe('names that differ only in case', () => {
  it.runIf(process.platform === 'win32' || process.platform === 'darwin')(
    "takes Puddle-History for the owner's skill where the file system ignores case",
    async () => {
      writeCopy({ 'SKILL.md': 'theirs' }, join(skills, 'Puddle-History'));
      await untouched(true, 'owner_skill');
    },
  );

  it.runIf(process.platform === 'linux')(
    'installs beside a Puddle-History folder on Linux and leaves it alone',
    async () => {
      writeCopy({ 'SKILL.md': 'theirs' }, join(skills, 'Puddle-History'));
      const { outcome } = await run(true);
      expect(outcome.state).toBe('installed');
      expect(folderTexts(join(skills, 'Puddle-History'))).toEqual({ 'SKILL.md': 'theirs' });
      expect(folderTexts(copy)).toEqual(SHIPPED_TEXTS);
    },
  );
});

describe('the launcher (F3)', () => {
  const windows = process.platform === 'win32';
  const launcher = () => join(copy, 'bin', 'puddle-history');
  const chmods = (calls: IoCall[]) => calls.filter((call) => call.op === 'chmod');

  it('installs the launcher with the skill', async () => {
    const { outcome } = await run(true);
    expect(outcome.state).toBe('installed');
    expect(folderTexts(copy)).toEqual(SHIPPED_TEXTS);
    expect(Object.keys(folderTexts(copy))).toContain('bin/puddle-history');
    const entry = ledger().skills[HISTORY_SKILL_NAME] as { files: Record<string, string> };
    expect(Object.keys(entry.files)).toHaveLength(3);
  });

  it.skipIf(windows)(
    'makes the launcher executable for its owner only (POSIX only: Windows has no exec bit)',
    async () => {
      const { calls } = await run(true);
      expect(lstatSync(launcher()).mode & 0o777).toBe(0o700);
      expect(lstatSync(join(copy, 'bin')).mode & 0o777).toBe(0o700);
      expect(lstatSync(join(copy, 'SKILL.md')).mode & 0o777).toBe(0o600);
      const made = chmods(calls);
      expect(made).toHaveLength(1);
      expect(made[0]!.path.startsWith(staging)).toBe(true);
      expect(made[0]!.path.endsWith(join('bin', 'puddle-history'))).toBe(true);
      expect(made[0]!.value).toBe(0o700);
    },
  );

  it.skipIf(!windows)('writes no mode change on Windows (Windows only)', async () => {
    const { outcome, calls } = await run(true);
    expect(outcome.state).toBe('installed');
    expect(chmods(calls)).toEqual([]);
  });

  it('updates a copy that has no launcher', async () => {
    writeCopy(OLD_TEXTS);
    writeLedger({ files: OLD });
    const { outcome } = await run(true);
    expect(outcome.state).toBe('installed');
    expect(folderTexts(copy)).toEqual(SHIPPED_TEXTS);
    const entry = ledger().skills[HISTORY_SKILL_NAME] as Record<string, unknown>;
    expect(Object.keys(entry.files as Record<string, string>)).toHaveLength(3);
    expect(entry.pending).toBeUndefined();
    expect(entry).toEqual({ files: SHIPPED });
  });

  it('removes the launcher with the copy', async () => {
    await run(true);
    expect(existsSync(launcher())).toBe(true);
    const { outcome } = await run(false);
    expect(outcome.state).toBe('off');
    expect(existsSync(copy)).toBe(false);
    expect(ledger()).toEqual({ version: 1, skills: {} });
  });

  describe('keeps a changed launcher folder as edited', () => {
    const edits: Array<[string, boolean, () => void]> = [
      [
        'an edited launcher byte',
        true,
        () => writeFileSync(launcher(), `${readFileSync(launcher(), 'utf8')}# mine\n`),
      ],
      ['an extra file in bin', true, () => writeFileSync(join(copy, 'bin', 'extra'), 'mine')],
      [
        'bin as a file',
        true,
        () => {
          rmSync(join(copy, 'bin'), { recursive: true });
          writeFileSync(join(copy, 'bin'), 'a file');
        },
      ],
      [
        'bin as a link or junction',
        true,
        () => {
          const target = join(root, 'bin-target');
          mkdirSync(target);
          writeFileSync(join(target, 'puddle-history'), readFileSync(launcher()), { mode: 0o700 });
          rmSync(join(copy, 'bin'), { recursive: true });
          linkDirectory(target, join(copy, 'bin'));
        },
      ],
      ['the launcher missing', true, () => rmSync(launcher())],
      ['the launcher at 0o600 (POSIX only)', !windows, () => chmodSync(launcher(), 0o600)],
    ];
    for (const [name, runs, edit] of edits) {
      it.skipIf(!runs)(name, async () => {
        await run(true);
        expect(existsSync(launcher())).toBe(true);
        edit();
        const before = treeSnapshot(root);
        const inspected = await run(true, {}, true);
        expect(inspected.outcome.state).toBe('edited');
        expect(mutatingCalls(inspected.calls)).toEqual([]);
        await untouched(false, 'edited');
        expect(treeSnapshot(root)).toEqual(before);
        expect(ledger().skills[HISTORY_SKILL_NAME]).toEqual({ files: SHIPPED });
      });
    }
  });

  it('accepts bin/ in the ledger and refuses other paths', async () => {
    const digest = sha256('x');
    writeLedger({ files: { 'SKILL.md': digest, 'bin/puddle-history': digest } });
    expect((await run(false, {}, true)).outcome.state).toBe('off');
    for (const name of ['bin/../x', 'other/x', 'bin/a/b', '/x', 'bin\\x']) {
      writeLedger({ files: { 'SKILL.md': digest, [name]: digest } });
      const { outcome, calls } = await run(false, {}, true);
      expect(outcome.state, name).toBe('ledger_unreadable');
      expect(mutatingCalls(calls), name).toEqual([]);
    }
  });
});
