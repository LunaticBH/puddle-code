import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HISTORY_SKILL_MODULE, historySkillModule } from './lib/history-skill.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const target = join(root, HISTORY_SKILL_MODULE);
const source = await historySkillModule(root);
if (process.argv.includes('--check')) {
  if ((await readFile(target, 'utf8')) !== source)
    throw new Error('History skill assets are stale; run node scripts/build-history-skill.mjs');
} else await writeFile(target, source);
