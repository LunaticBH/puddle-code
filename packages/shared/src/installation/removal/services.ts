import { z } from 'zod';
import { hostServiceReplacementSchema } from '../supervision.js';

const service = hostServiceReplacementSchema.shape;
const posixTarget = z
  .object({ kind: service.kind, name: service.name, domain: service.domain })
  .strict();
/**
 * A Windows home's supervision (stage 4 plan, S4-11): the per-home logon task
 * `Puddle <16 hex>` in Task Scheduler's root folder, owned by the user whose
 * SID is `domain`, which starts the resident supervisor that parents the
 * daemon and the connector. One service stands for both.
 */
const windowsTarget = z
  .object({
    kind: z.literal('windows'),
    name: z.string().regex(/^Puddle [0-9a-f]{16}$/),
    domain: z
      .string()
      .max(184)
      .regex(/^S-1-\d+(-\d+)+$/),
  })
  .strict();
const target = z.union([posixTarget, windowsTarget]);
const process = z.union([
  posixTarget.extend({
    pid: service.pid,
    invocation: service.invocation,
    controlGroup: service.controlGroup,
  }),
  // The supervisor, by its pid and creation time (null when it could not read its own).
  windowsTarget.extend({
    pid: service.pid,
    invocation: z.null(),
    controlGroup: z.null(),
    created_at_ms: z.number().int().nonnegative().safe().nullable(),
  }),
]);

/** Private host evidence only; no browser-selected service names, paths or commands. */
export const hostRemovalServiceReviewSchema = z
  .object({
    target,
    component: z.enum(['daemon', 'connector']),
    /**
     * Windows only: the home's supervision marker. `task`: the recorded source is
     * the exported task XML. `detached`: no task was ever registered, and the
     * source is the marker's bytes.
     */
    supervision: z.enum(['task', 'detached']).optional(),
    definition: z.string().min(1).max(4096),
    sourceDigest: service.definition_digest,
    definitionDigest: service.definition_digest,
    process: process.nullable(),
  })
  .strict()
  .superRefine((review, context) => {
    const observed = review.process;
    const expected = review.target;
    if (expected.kind === 'windows') {
      if (
        review.component !== 'daemon' ||
        review.supervision === undefined ||
        review.definition !== `\\${expected.name}` ||
        (observed &&
          (observed.kind !== 'windows' ||
            observed.name !== expected.name ||
            observed.domain !== expected.domain))
      )
        context.addIssue({ code: 'custom', message: 'Inconsistent removal service evidence' });
      return;
    }
    if (
      review.supervision !== undefined ||
      (expected.kind === 'systemd'
        ? expected.domain !== null || !expected.name.endsWith('.service')
        : expected.domain === null) ||
      (observed &&
        (observed.kind !== expected.kind ||
          observed.name !== expected.name ||
          observed.domain !== expected.domain ||
          (observed.kind === 'systemd'
            ? observed.invocation === null || observed.controlGroup === null
            : observed.invocation !== null || observed.controlGroup !== null)))
    )
      context.addIssue({ code: 'custom', message: 'Inconsistent removal service evidence' });
  });
export type HostRemovalServiceReview = z.infer<typeof hostRemovalServiceReviewSchema>;

export const hostRemovalServiceActionSchema = z.enum([
  'disable-remote',
  'stop-connector',
  'stop-daemon',
  'unregister-connector',
  'unregister-daemon',
  'unregister-disable-connector',
  'unregister-disable-daemon',
  'unregister-reset-connector',
  'unregister-reset-daemon',
  'unregister-delete-connector',
  'unregister-delete-daemon',
  'unregister-reload-connector',
  'unregister-reload-daemon',
  // Windows: the resident supervisor's own shutdown, before its task is deleted.
  'unregister-shutdown-daemon',
]);
export type HostRemovalServiceAction = z.infer<typeof hostRemovalServiceActionSchema>;

/** New journals record each independently observable effect; older coarse plans remain readable. */
export function hostRemovalUnregisterPlan(
  review: HostRemovalServiceReview,
): HostRemovalServiceAction[] {
  const component = review.component;
  if (review.target.kind === 'windows')
    return ['unregister-shutdown-daemon', 'unregister-delete-daemon'];
  return review.target.kind === 'systemd'
    ? [
        `unregister-disable-${component}`,
        `unregister-reset-${component}`,
        `unregister-delete-${component}`,
        `unregister-reload-${component}`,
      ]
    : [`unregister-delete-${component}`];
}

/** Durable service phase. This is neither runtime disposition nor file collection authority. */
export const hostRemovalServicesSchema = z
  .object({
    format: z.literal(1),
    id: z.uuid(),
    release_path: z.string().min(1).max(4096),
    services: z
      .array(
        z
          .object({
            review: hostRemovalServiceReviewSchema,
            // The original may contain environment values. Keep it only in private host storage.
            source: z.string().min(1).max(87_384),
          })
          .strict(),
      )
      .min(1)
      .max(2),
    actions: z
      .array(
        z
          .object({
            action: hostRemovalServiceActionSchema,
            state: z.enum(['planned', 'started', 'finished']),
          })
          .strict(),
      )
      .min(2)
      .max(11),
  })
  .strict()
  .superRefine((record, context) => {
    const components = record.services.map(({ review }) => review.component);
    const ordered = ['connector', 'daemon'].filter((component) =>
      components.includes(component as 'daemon' | 'connector'),
    );
    const plan = [
      ...(record.actions[0]?.action === 'disable-remote' ? ['disable-remote'] : []),
      ...ordered.map((component) => `stop-${component}`),
      ...ordered.flatMap((component) =>
        record.actions.some(({ action }) => action === 'unregister-daemon')
          ? [`unregister-${component}`]
          : hostRemovalUnregisterPlan(
              record.services.find(({ review }) => review.component === component)!.review,
            ),
      ),
    ];
    // A Windows home has one service (its supervisor) and only the stepwise plan.
    const windows = record.services.some(({ review }) => review.target.kind === 'windows');
    if (
      (windows &&
        (record.services.length !== 1 ||
          record.actions.some(({ action }) => action === 'unregister-daemon'))) ||
      new Set(components).size !== components.length ||
      !components.includes('daemon') ||
      JSON.stringify(record.actions.map(({ action }) => action)) !== JSON.stringify(plan)
    )
      context.addIssue({
        code: 'custom',
        message: 'Removal service plan does not match its inventory',
      });
    let unfinished = false;
    for (const { state } of record.actions) {
      if (unfinished && state !== 'planned')
        context.addIssue({ code: 'custom', message: 'Removal actions are not a serial prefix' });
      if (state !== 'finished') unfinished = true;
    }
  });
export type HostRemovalServices = z.infer<typeof hostRemovalServicesSchema>;
export const HOST_REMOVAL_SERVICES_BYTES = 256 * 1024;
