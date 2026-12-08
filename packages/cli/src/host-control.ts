import { hostUpdateControlRequestSchema } from '@puddle/shared';
import { clientHome } from './lib/paths.js';
import { relayHostControl } from './lib/auth/host-control-relay.js';
import { inspectHostLocally } from './lib/auth/host-inspection.js';
import { inspectStoredHostUpdate } from './lib/host/updates/inspection.js';
import { continueStoredHostUpdate } from './lib/host/updates/continuation.js';
import { serveParticipatingUpdate } from './lib/host/updates/channel.js';

// stdout is exclusively the bounded control protocol; diagnostics never contain credentials.
if (process.argv.length === 3 && process.argv[2] === '--participating-update') {
  await serveParticipatingUpdate(clientHome(), process.stdin, process.stdout);
} else if (
  process.argv.length === 3 &&
  ['--updates', '--continue-update'].includes(process.argv[2]!)
) {
  try {
    let input = '';
    for await (const chunk of process.stdin) {
      input += String(chunk);
      if (Buffer.byteLength(input) > 16 * 1024)
        throw new Error('Inspection input exceeds its limit');
    }
    const request = hostUpdateControlRequestSchema.parse(JSON.parse(input));
    const result =
      process.argv[2] === '--continue-update'
        ? await continueStoredHostUpdate(clientHome(), request.command)
        : inspectStoredHostUpdate(clientHome(), request.command);
    process.stdout.write(
      JSON.stringify({ t: 'host-update-result', request_id: request.request_id, result }) + '\n',
    );
  } catch {
    process.stdout.write(JSON.stringify({ t: 'error', code: 'rejected' }) + '\n');
  }
} else if (process.argv.includes('--inspect')) {
  const inspection = await inspectHostLocally(clientHome()).catch(() => ({
    t: 'error',
    code: 'rejected',
  }));
  process.stdout.write(JSON.stringify(inspection ?? { t: 'error', code: 'unavailable' }) + '\n');
} else {
  relayHostControl(clientHome(), process.stdin, process.stdout);
}
