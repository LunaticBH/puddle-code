import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { versionResponseSchema } from '../../src/api/connection/version.js';
import {
  controlResponseSchema,
  hostInspectionSchema,
} from '../../src/api/connection/connection-auth.js';
import { daemonVersionResponse, FORK_PROTOCOL_VERSION } from '../../src/fork/protocol.js';

// The wire field of the fork protocol counter (docs/roadmap/fork-protocol-counter.md D3, 5.7).

/** Official's `versionResponseSchema` at ef870991, as an official reader parses a reply. */
const officialVersionResponseSchema = z.object({
  version: z.string(),
  remote_notifications: z.boolean().optional(),
  remote_notification_previews: z.boolean().optional(),
  remote_image_uploads: z.boolean().optional(),
  remote_project_catalogue: z.boolean().optional(),
  remote_host_updates: z.boolean().optional(),
  protocol: z.object({
    major: z.number().int().nonnegative(),
    minor: z.number().int().nonnegative(),
  }),
});

describe('the version response', () => {
  const reply = daemonVersionResponse('0.6.1000');

  it('carries the fork counter inside the protocol object', () => {
    expect(reply).toEqual({
      version: '0.6.1000',
      protocol: { major: 28, minor: 46, fork: FORK_PROTOCOL_VERSION },
    });
    expect(versionResponseSchema.parse(reply)).toEqual(reply);
  });

  it('keeps a reply without the counter valid', () => {
    const older = { version: '0.6.4', protocol: { major: 28, minor: 46 } };
    expect(versionResponseSchema.parse(older)).toEqual(older);
  });

  it('refuses a counter that is not a non-negative integer', () => {
    for (const fork of [-1, 1.5, '121', null, Number.MAX_SAFE_INTEGER + 1])
      expect(
        versionResponseSchema.safeParse({ version: 'x', protocol: { major: 28, minor: 46, fork } })
          .success,
        String(fork),
      ).toBe(false);
  });

  it('is stripped by an official reader', () => {
    expect(officialVersionResponseSchema.parse(reply)).toEqual({
      version: '0.6.1000',
      protocol: { major: 28, minor: 46 },
    });
  });

  it('travels in host control inspection and authority messages', () => {
    const inspection = { t: 'inspection', port: 7000, version: reply, liveSessions: 0 };
    expect(hostInspectionSchema.parse(inspection).version).toEqual(reply);
    const authority = {
      t: 'authority',
      generation: '00000000-0000-4000-8000-000000000000',
      validForMs: 1000,
      port: 7000,
      version: reply,
    };
    const parsed = controlResponseSchema.parse(authority);
    expect(parsed.t === 'authority' && parsed.version).toEqual(reply);
  });
});
