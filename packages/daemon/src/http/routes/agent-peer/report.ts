/**
 * Report (peer agents X15, SPEC §6 "Agent peer routes"), as a row for the
 * guard in `guard.ts`. `POST /report` keeps one bounded note from the calling
 * chat for its own caller. The row takes both scopes: the right to report
 * follows provenance, which `peers/report.ts` checks, not the grant's scope.
 */
import { peerReportRequestSchema, type PeerReportRequest } from '@puddle/shared';
import type { PeerReports } from '../../../peers/report.js';
import type { PeerRouteSpec } from './guard.js';

export interface PeerReportRouteDeps {
  reports: Pick<PeerReports, 'report'>;
}

export function agentPeerReportRoutes(deps: PeerReportRouteDeps): PeerRouteSpec[] {
  return [
    {
      method: 'POST',
      path: '/report',
      scopes: ['caller', 'child'],
      kind: 'mutate',
      body: peerReportRequestSchema,
      handle: ({ caller, body }) => ({
        body: deps.reports.report(caller, body as PeerReportRequest),
      }),
    },
  ];
}
