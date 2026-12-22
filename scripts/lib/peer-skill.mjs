import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { format } from 'prettier';

/**
 * The puddle-peers skill for Claude Code (peer agents X18, roadmap 3.13 and
 * 3.14, SPEC §5 "Peer skill"). `SKILL.md` is composed here: fixed frontmatter
 * that pre-approves only the read verbs, then the caller guide of
 * `packages/shared/src/peers/guide.ts` with the launcher in its command block
 * and the static line in place of each other live block. The launcher
 * `bin/puddle-peer` is a source file. The generated TypeScript module holds
 * both as strings, since the daemon is bundled without a text loader.
 */
export const PEER_SKILL_SOURCE_DIR = 'packages/daemon/src/agents/claude-code/skills/puddle-peers';
export const PEER_SKILL_MODULE =
  'packages/daemon/src/agents/claude-code/skills/puddle-peers-assets.ts';

/** The launcher's path inside the skill folder. */
export const PEER_SKILL_LAUNCHER = 'bin/puddle-peer';

/** The verbs Claude may run without asking (roadmap 3.13, D8). */
export const PEER_SKILL_READ_VERBS = Object.freeze([
  'whoami',
  'guide',
  'list',
  'chats',
  'status',
  'asks',
  'wait',
  'reply',
  'observe',
]);

const GUIDE_SOURCE = 'packages/shared/src/peers/guide.ts';
const NAMES = ['SKILL.md', PEER_SKILL_LAUNCHER];
const MAX_BYTES = 65_536;
const LAUNCHER_FORM = '"${CLAUDE_SKILL_DIR}/bin/puddle-peer"';
const DESCRIPTION =
  "Open and use chats on the owner's other model accounts through Puddle, such as another Claude account or Codex. Use it for a second opinion from another model, a review of your work, a separate subtask, or to hand this chat to another account or model, when that clearly helps the owner's task. Run its guide command first.";

/** Every byte LF or printable ASCII, the last an LF and the one before it not. */
function asciiLf(bytes) {
  for (const byte of bytes) if (byte !== 0x0a && (byte < 0x20 || byte > 0x7e)) return false;
  const n = bytes.length;
  return n >= 2 && bytes[n - 1] === 0x0a && bytes[n - 2] !== 0x0a;
}

/** The shared guide module, bundled in memory: it imports nothing and holds only data. */
async function sharedGuide() {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const result = await build({
    entryPoints: [join(root, GUIDE_SOURCE)],
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    write: false,
    logLevel: 'silent',
  });
  const code = result.outputFiles[0].text;
  return import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
}

/** The installed copy's command block: the launcher in Bash, the long forms as fallbacks. */
function commandBlock(forms) {
  return [
    'In the Bash tool, type this form:',
    '',
    `  ${LAUNCHER_FORM}`,
    '',
    'If the Bash tool says that form was not found or cannot run, type this',
    'form in the Bash tool instead, and keep using it in this session:',
    '',
    `  ${forms.posix}`,
    '',
    'In the PowerShell tool, always type this form:',
    '',
    `  ${forms.powershell}`,
  ].join('\n');
}

/** SKILL.md as it must be on disk. */
export async function peerSkillMarkdown() {
  const guide = await sharedGuide();
  const forms = guide.PEER_COMMAND_FORMS;
  const rules = [
    ['Bash', LAUNCHER_FORM],
    ['Bash', forms.posix],
    ['PowerShell', forms.powershell],
  ].flatMap(([tool, form]) =>
    PEER_SKILL_READ_VERBS.flatMap((verb) => [
      `  - '${tool}(${form} ${verb})'`,
      `  - '${tool}(${form} ${verb} *)'`,
    ]),
  );
  const body = guide.fillPeerGuide({
    command: commandBlock(forms),
    peers: guide.PEER_GUIDE_STATIC_LINE,
    limits: guide.PEER_GUIDE_STATIC_LINE,
  });
  return [
    '---',
    'name: puddle-peers',
    `description: "${DESCRIPTION}"`,
    'allowed-tools:',
    ...rules,
    '---',
    '',
    body,
  ].join('\n');
}

/** The two files, `SKILL.md` then the launcher, each `{ name, text, bytes, sha256, executable }`. */
export async function peerSkillFiles(root) {
  const files = [];
  for (const name of NAMES) {
    const bytes = await readFile(join(root, PEER_SKILL_SOURCE_DIR, ...name.split('/')));
    if (bytes.length > MAX_BYTES) throw new Error(`${name} is larger than 64 KiB`);
    if (!asciiLf(bytes))
      throw new Error(`${name} must be ASCII with LF line ends and end with one LF`);
    const text = bytes.toString('latin1');
    if (name === 'SKILL.md' && !text.startsWith('---\n'))
      throw new Error('SKILL.md must start with a frontmatter line');
    if (name === PEER_SKILL_LAUNCHER && !text.startsWith('#!/bin/sh\n'))
      throw new Error('bin/puddle-peer must start with #!/bin/sh');
    files.push({
      name,
      text,
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      executable: name === PEER_SKILL_LAUNCHER,
    });
  }
  return files;
}

/** The SHA-256 of `<name>\0<sha256>\n` for each file in order: one value for the set. */
export function peerSkillDigest(files) {
  const hash = createHash('sha256');
  for (const file of files) hash.update(`${file.name}\0${file.sha256}\n`);
  return hash.digest('hex');
}

/** The generated module's source, formatted as the repository's other generated modules. */
export async function peerSkillModule(root) {
  const files = await peerSkillFiles(root);
  const entries = files
    .map(
      (file) =>
        `Object.freeze({ name: ${JSON.stringify(file.name)}, text: ${JSON.stringify(file.text)}, bytes: ${String(file.bytes)}, sha256: ${JSON.stringify(file.sha256)}, executable: ${String(file.executable)} }),`,
    )
    .join('\n');
  const source = [
    '// Generated by scripts/build-peer-skill.mjs; do not edit.',
    `// Sources: ${PEER_SKILL_SOURCE_DIR}/SKILL.md and bin/puddle-peer.`,
    '',
    '/** One file of the puddle-peers skill, as the installer writes it (UTF-8, the launcher executable on POSIX). */',
    'export interface PeerSkillFile {',
    "  readonly name: 'SKILL.md' | 'bin/puddle-peer';",
    '  readonly text: string;',
    '  readonly bytes: number;',
    '  readonly sha256: string;',
    '  readonly executable: boolean;',
    '}',
    '',
    "/** The skill's folder name under `<config>/skills/`. */",
    "export const PEER_SKILL_NAME = 'puddle-peers';",
    '',
    "/** The launcher's path inside the skill folder. */",
    `export const PEER_SKILL_LAUNCHER = '${PEER_SKILL_LAUNCHER}';`,
    '',
    'export const PEER_SKILL_FILES: readonly PeerSkillFile[] = Object.freeze([',
    entries,
    '] as const);',
    '',
    '/** SHA-256 of `<name>\\0<sha256>\\n` for SKILL.md and bin/puddle-peer in that order. */',
    `export const PEER_SKILL_DIGEST = ${JSON.stringify(peerSkillDigest(files))};`,
    '',
  ].join('\n');
  return format(source, { parser: 'typescript', singleQuote: true, printWidth: 100 });
}
