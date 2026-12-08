#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { win32 } from 'node:path';
import { disableCurrentDirectorySearch } from '@puddle/shared/node/platform';
import { runWindowsSupervisor } from './supervision/windows/main.js';

/**
 * The resident Windows supervisor (stage 2 plan, S2-8):
 * `node windows-supervisor.js --home <home>`. See supervision/windows/.
 * The selected daemon's startup starts it (host/startup/windows.ts).
 */

declare const __PUDDLED_VERSION__: string | undefined;

function appVersion(): string {
  if (typeof __PUDDLED_VERSION__ !== 'undefined') return __PUDDLED_VERSION__;
  return (
    JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
    }
  ).version;
}

if (process.argv.includes('--version')) {
  console.log(`puddle-supervisor ${appVersion()}`);
  process.exit(0);
}
if (process.platform !== 'win32') {
  console.error('puddle-supervisor runs on Windows hosts only');
  process.exit(1);
}
const flag = process.argv.indexOf('--home');
const value = flag === -1 ? undefined : process.argv[flag + 1];
if (!value || process.argv.length !== 4) {
  console.error('Usage: windows-supervisor.js --home <home>');
  process.exit(2);
}
disableCurrentDirectorySearch();
process.exit(await runWindowsSupervisor({ home: win32.resolve(value) }));
