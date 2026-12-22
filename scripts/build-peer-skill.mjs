import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PEER_SKILL_MODULE,
  PEER_SKILL_SOURCE_DIR,
  peerSkillMarkdown,
  peerSkillModule,
} from './lib/peer-skill.mjs';

// Composes the puddle-peers SKILL.md from the shared caller guide, then the
// asset module from the skill's source files. `--check` fails on any drift.
const root = fileURLToPath(new URL('../', import.meta.url));
const markdownPath = join(root, PEER_SKILL_SOURCE_DIR, 'SKILL.md');
const modulePath = join(root, PEER_SKILL_MODULE);
const check = process.argv.includes('--check');
const stale = 'Peer skill assets are stale; run node scripts/build-peer-skill.mjs';

const markdown = await peerSkillMarkdown();
if (check) {
  if ((await readFile(markdownPath, 'utf8')) !== markdown) throw new Error(stale);
} else await writeFile(markdownPath, markdown);

const source = await peerSkillModule(root);
if (check) {
  if ((await readFile(modulePath, 'utf8')) !== source) throw new Error(stale);
} else await writeFile(modulePath, source);
