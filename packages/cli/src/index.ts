#!/usr/bin/env node
import { disableCurrentDirectorySearch } from '@puddle/shared/node/platform';
import { parseArgs } from './cli/args.js';
import { run } from './cli/run.js';
import { exitCli } from './cli/exit.js';
import { CliError } from './lib/types.js';

// Windows: a programme name that reaches spawn unresolved never runs from the
// working directory. POSIX never searches it.
disableCurrentDirectorySearch();

try {
  const command = parseArgs(process.argv.slice(2));
  exitCli(await run(command));
} catch (err) {
  if (err instanceof CliError) {
    process.stderr.write(`Puddle: ${err.message}\n`);
    if (err.hint !== undefined) process.stderr.write(`  hint: ${err.hint}\n`);
    exitCli(1);
  } else throw err;
}
