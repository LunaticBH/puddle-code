/**
 * A child that opens a database through the real `openDatabase` and ends
 * itself with SIGKILL at one point of the open (plan 1.4, "a real process
 * kill"). Bundled by test/db/fork/interruptions.test.ts. On Windows Node maps
 * SIGKILL to TerminateProcess, so nothing runs after it either.
 */
import { openDatabase } from '../../../src/db/db.js';

const [file, at] = process.argv.slice(2);
if (!file || !at) throw new Error('usage: <database file> <inside-bridge|after-bridge|copying>');
const kill = (): never => {
  process.kill(process.pid, 'SIGKILL');
  throw new Error('still running after SIGKILL');
};
openDatabase(file, {
  steps: {
    inside: (step) => {
      if (at === 'inside-bridge' && step.track === 'bridge') kill();
    },
    after: (step) => {
      if (at === 'after-bridge' && step.track === 'bridge') kill();
    },
    copying: () => {
      if (at === 'copying') kill();
    },
  },
}).close();
// The open finished without reaching its point: the caller fails on this code.
process.exit(3);
