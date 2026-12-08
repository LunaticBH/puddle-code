import { createHash, type Hash } from 'node:crypto';
import {
  closeSync,
  constants,
  createReadStream,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  writeFileSync,
  type BigIntStats,
} from 'node:fs';
import { lstat, readdir, readlink, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { HostStageReceipt } from '../../../installation/stage.js';
import { normaliseJunctionTarget } from './selector.js';

/**
 * A TypeScript port of install.sh's stage receipt (the `.puddle-stage.json`
 * heredoc), with the same bounds: 100 000 entries, 2 GiB and 30 seconds
 * (stage 4 plan, S4-5). With a POSIX `platform` it computes the heredoc's
 * digest and writes its bytes exactly (shared/test/installation/
 * stage-receipt-port.test.ts compares them on one fixture).
 *
 * Windows has no mode bits, so the Windows tree digest is defined without
 * them: each entry hashes `[name, type, reparse, size]`, where `reparse` is
 * whether Node reports the entry as a link (a junction or symbolic link),
 * and a link hashes its normalised target. The root hashes
 * `['', 'directory', false, null]`. A Windows receipt therefore never
 * matches a POSIX one, and receipts are never compared across operating
 * systems. The record itself keeps format 1 (hostStageRecordSchema).
 */

export const STAGE_RECEIPT_MARKER = '.puddle-stage.json';

export interface StageLimits {
  files: number;
  bytes: number;
  ms: number;
}

export const STAGE_LIMITS: StageLimits = { files: 100_000, bytes: 2 * 1024 ** 3, ms: 30_000 };

export interface StageReceiptOptions {
  /** Which digest to compute: the Windows one on win32, install.sh's elsewhere. */
  platform?: NodeJS.Platform;
  limits?: Partial<StageLimits>;
  now?: () => number;
}

const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

class Budget {
  files = 0;
  bytes = 0;
  readonly deadline: number;
  readonly limits: StageLimits;
  constructor(
    options: StageReceiptOptions,
    readonly now = options.now ?? Date.now,
  ) {
    this.limits = { ...STAGE_LIMITS, ...options.limits };
    this.deadline = now() + this.limits.ms;
  }
  check() {
    if (
      this.files > this.limits.files ||
      this.bytes > this.limits.bytes ||
      this.now() > this.deadline
    )
      throw Error('Stage verification limit exceeded');
  }
}

async function contents(file: string, hash: Hash, budget: Budget): Promise<void> {
  const entry = await stat(file);
  if (!entry.isFile() || budget.bytes + entry.size > budget.limits.bytes)
    throw Error('Stage verification limit exceeded');
  for await (const chunk of createReadStream(file) as AsyncIterable<Buffer>) {
    budget.bytes += chunk.length;
    budget.check();
    hash.update(chunk);
  }
}

function unchanged(before: BigIntStats, after: BigIntStats): boolean {
  return (
    before.ino === after.ino &&
    before.size === after.size &&
    before.mtimeNs === after.mtimeNs &&
    before.ctimeNs === after.ctimeNs
  );
}

async function tree(
  directory: string,
  relative: string,
  hash: Hash,
  budget: Budget,
  windows: boolean,
): Promise<void> {
  const entries = (await readdir(directory)).sort();
  for (const entry of entries) {
    if (!relative && entry === STAGE_RECEIPT_MARKER) continue;
    budget.files++;
    budget.check();
    const name = relative ? relative + '/' + entry : entry;
    const file = join(directory, entry);
    const info = await lstat(file, { bigint: true });
    const type = info.isDirectory()
      ? 'directory'
      : info.isFile()
        ? 'file'
        : info.isSymbolicLink()
          ? 'symlink'
          : null;
    if (!type) throw Error('Unsupported staged file type');
    const size = info.isFile() ? Number(info.size) : null;
    hash.update(
      JSON.stringify(
        windows
          ? [name, type, info.isSymbolicLink(), size]
          : [name, type, Number(info.mode & 0o777n), size],
      ),
    );
    if (info.isDirectory()) await tree(file, name, hash, budget, windows);
    else if (info.isFile()) await contents(file, hash, budget);
    else {
      const target = await readlink(file);
      hash.update(windows ? (normaliseJunctionTarget(target) ?? target) : target);
    }
    hash.update('\0');
    if (!unchanged(info, await lstat(file, { bigint: true })))
      throw Error('Staged tree changed during verification');
  }
}

/** The tree digest a receipt binds, the marker itself excluded. */
export async function hashStageTree(root: string, options: StageReceiptOptions = {}) {
  return hashTree(root, options, new Budget(options));
}

async function hashTree(root: string, options: StageReceiptOptions, budget: Budget) {
  const windows = (options.platform ?? process.platform) === 'win32';
  const before = lstatSync(root, { bigint: true });
  const hash = createHash('sha256');
  hash.update(
    JSON.stringify(['', 'directory', windows ? false : Number(before.mode & 0o777n), null]),
  );
  await tree(root, '', hash, budget, windows);
  const after = lstatSync(root, { bigint: true });
  if (
    before.ino !== after.ino ||
    before.mtimeNs !== after.mtimeNs ||
    before.ctimeNs !== after.ctimeNs
  )
    throw Error('Staged tree changed during verification');
  return hash.digest('hex');
}

export interface StageReceiptInput {
  component: HostStageReceipt['record']['component'];
  version: string;
}

/**
 * Write the receipt of a newly extracted generation (exclusive create, 0600
 * on POSIX) and return what install.sh prints: `{record, digest}`.
 */
export async function createStageReceipt(
  root: string,
  input: StageReceiptInput & { archive: string; checksumVerified: boolean },
  options: StageReceiptOptions = {},
): Promise<HostStageReceipt> {
  const budget = new Budget(options);
  const treeDigest = await hashTree(root, options, budget);
  const protocolFile = join(root, input.component === 'runtime' ? 'RUNTIME_PROTOCOL' : 'PROTOCOL');
  const protocolStat = lstatSync(protocolFile);
  if (!protocolStat.isFile() || protocolStat.size > 33)
    throw Error('Invalid stage protocol metadata');
  const match = /^(\d+)\.(\d+)$/.exec(readFileSync(protocolFile, 'utf8').trim());
  if (!match || !match.slice(1).every((part) => Number.isSafeInteger(Number(part))))
    throw Error('Invalid stage protocol metadata');
  const archiveHash = createHash('sha256');
  await contents(input.archive, archiveHash, budget);
  const record = {
    format: 1 as const,
    component: input.component,
    generation: basename(root),
    version: input.version,
    protocol: { major: Number(match[1]), minor: Number(match[2]) },
    archive_sha256: archiveHash.digest('hex'),
    tree_sha256: treeDigest,
    checksum_verified: input.checksumVerified,
  };
  const body = JSON.stringify(record) + '\n';
  const fd = openSync(join(root, STAGE_RECEIPT_MARKER), 'wx', 0o600);
  try {
    writeFileSync(fd, body);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  // Windows has no directory flush (syncPrivateDirectory): NTFS logs the
  // new entry's metadata itself. The real OS decides, not the digest's platform.
  if (process.platform !== 'win32')
    for (const directory of [root, dirname(root)]) {
      const handle = openSync(directory, 'r');
      try {
        fsyncSync(handle);
      } finally {
        closeSync(handle);
      }
    }
  return { record, digest: digest(body) };
}

/** Check a generation still matches its receipt, as install.sh's activation does. */
export async function verifyStageReceipt(
  root: string,
  input: StageReceiptInput & { expectedDigest: string },
  options: StageReceiptOptions & { uid?: number } = {},
): Promise<void> {
  const windows = (options.platform ?? process.platform) === 'win32';
  const treeDigest = await hashTree(root, options, new Budget(options));
  const file = join(root, STAGE_RECEIPT_MARKER);
  const body = windows ? readWindowsReceipt(file) : readPosixReceipt(file, options.uid);
  if (digest(body) !== input.expectedDigest) throw Error('Stage receipt digest mismatch');
  const record = JSON.parse(body.toString('utf8')) as Record<string, unknown>;
  if (
    record.format !== 1 ||
    record.generation !== basename(root) ||
    record.component !== input.component ||
    record.version !== input.version ||
    record.tree_sha256 !== treeDigest
  )
    throw Error('Staged release no longer matches its receipt');
}

function readBounded(fd: number): Buffer {
  const buffer = Buffer.alloc(4097);
  const size = readSync(fd, buffer, 0, buffer.length, 0);
  if (size > 4096) throw Error('Stage receipt exceeds its limit');
  return buffer.subarray(0, size);
}

function readPosixReceipt(file: string, uid = process.getuid?.()): Buffer {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > 4096 || (info.mode & 0o077) !== 0 || info.uid !== uid)
      throw Error('Invalid stage receipt');
    return readBounded(fd);
  } finally {
    closeSync(fd);
  }
}

/** No owner or mode bits: refuse a link, and a file replaced between lstat and open. */
function readWindowsReceipt(file: string): Buffer {
  const before = lstatSync(file, { bigint: true });
  if (before.isSymbolicLink() || !before.isFile() || before.size > 4096n)
    throw Error('Invalid stage receipt');
  const fd = openSync(file, constants.O_RDONLY);
  try {
    const opened = fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.ino !== before.ino || opened.dev !== before.dev)
      throw Error('Invalid stage receipt');
    return readBounded(fd);
  } finally {
    closeSync(fd);
  }
}
