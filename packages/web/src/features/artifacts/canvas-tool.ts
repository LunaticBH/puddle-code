import { AppWindow } from 'lucide-react';

/**
 * The Artifacts tool on upstream's left tool rail (artifacts and schedules A2).
 * It shows only where the project offers Artifacts, and last, so the other
 * tools keep their places when it appears. Its choice stays window-local
 * (`artifacts-choice.ts`) and never becomes a `sidebar_mode` value.
 */
export const ARTIFACTS_TOOL = { key: 'artifacts', name: 'Artifacts', icon: AppWindow } as const;

/** The rail's tools with Artifacts added where it is offered. */
export function withArtifactsTool<T>(
  tools: readonly T[],
  offered: boolean,
): readonly (T | typeof ARTIFACTS_TOOL)[] {
  return offered ? [...tools, ARTIFACTS_TOOL] : tools;
}
