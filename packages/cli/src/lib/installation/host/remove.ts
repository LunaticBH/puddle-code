import {
  supportsApplicationFeature,
  hostRemovalFinishSchema,
  hostRemovalRuntimeReviewSchema,
  type HostRemovalFinish,
  type HostRemovalRuntimeReview,
} from '@puddle/shared';
import { randomUUID } from 'node:crypto';
import { windowsOps } from '../../host/windows/ops.js';
import type { ExecResult, Transport } from '../../transport/transport.js';
import { CliError } from '../../types.js';
import {
  inspectHostRemoval,
  removalFailure,
  selectedHostCapabilities,
  selectedHostHelper,
} from './helper.js';

export async function requireHostRemovalSupport(transport: Transport): Promise<void> {
  const capabilities = await selectedHostCapabilities(transport);
  if (!supportsApplicationFeature(capabilities?.application, { major: 25, minor: 19 }))
    throw new CliError(
      'upgrade_failed',
      'This host does not support coordinated runtime-preserving removal',
      'Upgrade the daemon before removing it; persistent installations cannot use legacy deletion',
    );
}

/**
 * A Windows host's helper runs the supervisor's stops and shutdown, each
 * waiting up to a minute, and any runtime stops: it is given longer than an
 * SSH command, since a helper cut short leaves its step to be recovered.
 */
const WINDOWS_REMOVAL_MS = 300_000;

/** The selected helper with one removal action: argv on Windows, a command line elsewhere. */
function removalHelper(
  transport: Transport,
  args: string[],
  timeoutMs: number,
): Promise<ExecResult> {
  const windows = windowsOps(transport);
  if (windows) return windows.runSelectedHelper(args, Math.max(timeoutMs, WINDOWS_REMOVAL_MS));
  return transport.exec(`${selectedHostHelper} ${args.join(' ')}`, { timeoutMs });
}

/** Call only after explicit consent to stop daemon-owned work and disable remote access. */
export async function prepareHostRemoval(transport: Transport): Promise<HostRemovalRuntimeReview> {
  await requireHostRemovalSupport(transport);
  const state = await inspectHostRemoval(transport);
  if (state.state === 'restoring') throw removalFailure();
  const id = state.state === 'removed' || state.state === 'removing' ? state.id : null;
  const result = await removalHelper(
    transport,
    ['--prepare-removal', ...(id ? [id] : [])],
    120_000,
  );
  if (result.code !== 0 || Buffer.byteLength(result.stdout) > 512 * 1024) throw removalFailure();
  try {
    const review = hostRemovalRuntimeReviewSchema.parse(JSON.parse(result.stdout));
    if (id && id !== review.id) throw removalFailure();
    return review;
  } catch {
    throw removalFailure();
  }
}

export async function finishHostRemoval(
  transport: Transport,
  input: Omit<HostRemovalFinish, 'attempt_id'>,
): Promise<void> {
  await requireHostRemovalSupport(transport);
  const request = hostRemovalFinishSchema.parse({ ...input, attempt_id: randomUUID() });
  try {
    // Schema-validated UUID, hex digest and enum are literal shell arguments.
    await removalHelper(
      transport,
      [
        '--finish-removal',
        request.id,
        request.fingerprint,
        request.attempt_id,
        request.disposition,
      ],
      120_000,
    );
  } catch {
    /* A lost reply is followed only by exact receipt inspection. */
  }
  const result = await removalHelper(transport, ['--inspect-removal-result'], 15_000);
  if (result.code !== 0 || Buffer.byteLength(result.stdout) > 4096) throw removalFailure();
  try {
    const receipt = hostRemovalFinishSchema.parse(JSON.parse(result.stdout));
    if (JSON.stringify(receipt) !== JSON.stringify(request)) throw removalFailure();
  } catch {
    throw removalFailure();
  }
  const observed = await inspectHostRemoval(transport);
  if (observed.state !== 'removed' || observed.id !== request.id) throw removalFailure();
}
