import { dirname, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { disableCurrentDirectorySearch } from '@puddle/shared/node/platform';
import { runWindowsSupervisor } from '../../src/supervision/windows/main.js';

/**
 * The resident Windows supervisor as the runtime fixture bundles it
 * (`supervisor.mjs`, beside `puddler.mjs`): the production composition,
 * with owner executables allowed in this bundle's directory and in the
 * test run's node directory instead of a release under
 * `<home>\bin\versions`. Only this entry passes those roots; the
 * production entry (src/windows-supervisor.ts) has no way to.
 *
 *   node supervisor.mjs --home <home>
 */
const flag = process.argv.indexOf('--home');
const home = flag === -1 ? undefined : process.argv[flag + 1];
if (!home) throw new Error('Usage: supervisor.mjs --home <home>');
disableCurrentDirectorySearch();
process.exit(
  await runWindowsSupervisor({
    home: win32.resolve(home),
    allowedRoots: [dirname(fileURLToPath(import.meta.url)), dirname(process.execPath)],
  }),
);
