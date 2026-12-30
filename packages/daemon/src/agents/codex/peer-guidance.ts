import { createHash } from 'node:crypto';
import { lstat, open, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { PEER_COMMAND_FORMS } from '@puddle/shared';
import type {
  HistorySkillContext,
  PeerInstructionsOutcome,
  PeerInstructionsState,
} from '../adapter.js';

/**
 * Codex's peer guidance (peer agents X19, roadmap 3.13, SPEC §5 "Peer skill").
 *
 * The channel rests on the facts recorded for codex-cli 0.177.4 on Windows
 * (2026-12-21). No Codex was run for this module. XF7: the prompt preview
 * (`codex debug prompt-input`) showed `-c developer_instructions` added as an
 * extra developer message on a fresh launch, and an `AGENTS.md` in
 * `CODEX_HOME` read in the same preview, the home file first. Neither was
 * seen on `resume`, through the lifecycle bridge or through `exec`, and `-c`
 * is labelled deprecated. D15 gives the argv pointer only where XF7 holds for
 * launch and resume, which no Puddle path does, so every Codex account gets
 * the pointer in `<CODEX_HOME>/AGENTS.md` and no launch argument changes.
 * Whether Codex reads the home file on resume, through the bridge and in
 * `exec` is still open (XM4).
 *
 * The file is created only when absent, exclusively, after its intent is in
 * the ledger `puddle-guidance.json`. A file the ledger does not name is the
 * owner's and is never changed (`owner_file`). Puddle's copy is replaced or
 * removed only while it still matches the ledger. Never throws.
 */
export const CODEX_PEER_INSTRUCTIONS_FILE = 'AGENTS.md';
export const CODEX_PEER_LEDGER = 'puddle-guidance.json';
/** The pointer must fit beside a prompt on a Windows command line (roadmap 3.13). */
export const CODEX_PEER_POINTER_MAX_BYTES = 600;

const LEDGER_MAX_BYTES = 4 * 1024;
/** Larger than any text Puddle writes: never hashed, never Puddle's. */
const FILE_MAX_BYTES = 64 * 1024;
const MARKER = '<!-- Written by Puddle for peer agents. Puddle removes it when peers are off. -->';

/**
 * The file's text: the marker and the pointer of roadmap 3.13. On Windows only
 * the PowerShell line, because Codex runs commands there with Windows
 * PowerShell 5.1 and `-Command` (XF9), which has no `&&`.
 */
export function codexPeerInstructions(platform: NodeJS.Platform = process.platform): string {
  const commands =
    platform === 'win32'
      ? [`  ${PEER_COMMAND_FORMS.powershell} guide`]
      : [
          `  ${PEER_COMMAND_FORMS.posix} guide`,
          `  PowerShell: ${PEER_COMMAND_FORMS.powershell} guide`,
        ];
  return [
    MARKER,
    "Puddle peers: you can start and use chats on the owner's other model accounts.",
    'Run the guide first for the rules and the live list:',
    ...commands,
    "Use it only when it clearly helps the owner's task. Never use it to get round a permission question.",
    '',
  ].join('\n');
}

/** Only the removal of Puddle's copy, so a test can show a held file. */
export interface CodexGuidanceIo {
  rm(path: string): Promise<void>;
}

const nodeIo: CodexGuidanceIo = { rm: (path) => rm(path, { force: false }) };

const entrySchema = z.strictObject({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  pending: z.literal(true).optional(),
});
const ledgerSchema = z.strictObject({
  version: z.literal(1),
  files: z.strictObject({ 'AGENTS.md': entrySchema }),
});
type Entry = z.infer<typeof entrySchema>;

type Seen =
  | { readonly kind: 'missing' }
  | { readonly kind: 'foreign' }
  | { readonly kind: 'large' }
  | { readonly kind: 'file'; readonly digest: string };

class Due extends Error {}

export async function reconcileCodexPeerGuidance(
  configDir: string,
  enabled: boolean,
  context?: HistorySkillContext,
  options: { platform?: NodeJS.Platform; io?: CodexGuidanceIo } = {},
): Promise<PeerInstructionsOutcome> {
  const platform = options.platform ?? process.platform;
  try {
    const state = await settle(
      configDir,
      enabled,
      context?.inspect === true,
      platform,
      options.io ?? nodeIo,
    );
    return { state, logDetail: null };
  } catch (error) {
    if (error instanceof Due)
      return { state: enabled ? 'install_due' : 'removal_due', logDetail: null };
    return {
      state: 'failed',
      logDetail: `${join(configDir, CODEX_PEER_INSTRUCTIONS_FILE)}: ${codeOf(error)}`,
    };
  }
}

async function settle(
  configDir: string,
  enabled: boolean,
  inspect: boolean,
  platform: NodeJS.Platform,
  io: CodexGuidanceIo,
): Promise<PeerInstructionsState> {
  const file = join(configDir, CODEX_PEER_INSTRUCTIONS_FILE);
  const text = codexPeerInstructions(platform);
  const want = digestOf(text);
  const read = await readLedger(configDir);
  if (read === 'unreadable') return 'ledger_unreadable';
  let entry = read;
  const seen = await inspectFile(file);
  const write = async (next: Entry | null) => {
    entry = next;
    if (!inspect) await writeLedger(configDir, next);
  };
  // A run stopped between the ledger's intent and the file: the file decides.
  if (entry?.pending === true) {
    if (seen.kind === 'file' && seen.digest === entry.sha256) await write({ sha256: entry.sha256 });
    else await write(null);
  }
  const current = entry as Entry | null;
  const ours =
    current !== null &&
    seen.kind === 'file' &&
    (seen.digest === current.sha256 || seen.digest === want);

  if (!enabled) {
    if (current === null) return 'off';
    if (seen.kind === 'missing' || seen.kind === 'foreign') {
      await write(null);
      return 'off';
    }
    if (!ours) return 'edited';
    if (inspect) return 'removal_due';
    await busyAsDue(platform, () => io.rm(file));
    await write(null);
    return 'off';
  }

  if (seen.kind === 'missing') {
    if (inspect) return 'install_due';
    await write({ sha256: want, pending: true });
    const created = await busyAsDue(platform, () => createExclusive(file, text));
    if (!created) {
      // Someone created the file after it was read: it is theirs.
      await write(null);
      return 'owner_file';
    }
    await write({ sha256: want });
    return 'installed';
  }
  if (seen.kind === 'foreign' || current === null) {
    if (current !== null) await write(null);
    return 'owner_file';
  }
  if (!ours) return 'edited';
  if (seen.kind === 'file' && seen.digest === want) {
    if (current.sha256 !== want) await write({ sha256: want });
    return 'installed';
  }
  // Puddle's older text, unchanged since it was written.
  if (inspect) return 'install_due';
  const replaced = await busyAsDue(platform, () => replaceOwn(file, current.sha256, text));
  if (!replaced) return 'edited';
  await write({ sha256: want });
  return 'installed';
}

async function readLedger(configDir: string): Promise<Entry | null | 'unreadable'> {
  const path = join(configDir, CODEX_PEER_LEDGER);
  let stat;
  try {
    stat = await lstat(path);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return null;
    throw error;
  }
  if (!stat.isFile() || stat.size > LEDGER_MAX_BYTES) return 'unreadable';
  try {
    const value: unknown = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(await readFile(path)),
    );
    return ledgerSchema.parse(value).files['AGENTS.md'];
  } catch {
    return 'unreadable';
  }
}

/** Through a temporary file renamed over the ledger, or the ledger removed when it names nothing. */
async function writeLedger(configDir: string, entry: Entry | null): Promise<void> {
  const path = join(configDir, CODEX_PEER_LEDGER);
  if (entry === null) {
    await rm(path, { force: true });
    return;
  }
  const temporary = `${path}.tmp`;
  await rm(temporary, { force: true });
  const document = { version: 1, files: { 'AGENTS.md': entry } };
  await writeNew(temporary, `${JSON.stringify(document, null, 2)}\n`);
  try {
    await rename(temporary, path);
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

async function inspectFile(path: string): Promise<Seen> {
  let stat;
  try {
    stat = await lstat(path);
  } catch (error) {
    if (codeOf(error) === 'ENOENT') return { kind: 'missing' };
    throw error;
  }
  if (stat.isSymbolicLink() || !stat.isFile()) return { kind: 'foreign' };
  if (stat.size > FILE_MAX_BYTES) return { kind: 'large' };
  return { kind: 'file', digest: digestOf(await readFile(path)) };
}

/** False when the name already exists: never replaces anything. */
async function createExclusive(path: string, text: string): Promise<boolean> {
  try {
    await writeNew(path, text);
    return true;
  } catch (error) {
    if (codeOf(error) === 'EEXIST') return false;
    throw error;
  }
}

/** False when the file changed since it was read, so the owner's edit stays. */
async function replaceOwn(path: string, recorded: string, text: string): Promise<boolean> {
  const temporary = `${path}.puddle-new`;
  await rm(temporary, { force: true });
  await writeNew(temporary, text);
  try {
    const seen = await inspectFile(path);
    if (seen.kind !== 'file' || seen.digest !== recorded) {
      await rm(temporary, { force: true });
      return false;
    }
    await rename(temporary, path);
    return true;
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

async function writeNew(path: string, text: string): Promise<void> {
  const handle = await open(path, 'wx', 0o600);
  try {
    await handle.writeFile(text, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Windows: a file another process holds open is left due for a later run. */
async function busyAsDue<T>(platform: NodeJS.Platform, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    const code = codeOf(error);
    if (platform === 'win32' && (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES'))
      throw new Due();
    throw error;
  }
}

function digestOf(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function codeOf(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' ? code : 'error';
}
