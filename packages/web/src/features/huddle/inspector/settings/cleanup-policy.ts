import type { HuddleDefinition } from '@puddle/shared';

type Cleanup = HuddleDefinition['execution']['cleanup'];

/**
 * The cleanup choices the inspector offers. `stop-completed` (artifacts and
 * schedules A8) is set in `huddle.json` only for now, so a graph that already
 * uses it shows it as a disabled option rather than an empty field.
 */
export function cleanupOptions(
  saved: Cleanup,
): Array<{ value: Cleanup; label: string; disabled?: boolean }> {
  return [
    { value: 'stop-owned', label: 'Stop owned agents' },
    { value: 'retain-owned', label: 'Keep owned agents' },
    ...(saved === 'stop-completed'
      ? [
          {
            value: 'stop-completed' as const,
            label: 'Stop agents of finished runs · set in source',
            disabled: true,
          },
        ]
      : []),
  ];
}

/** When the selected policy acts on the agents a run spawned. */
export function cleanupHelp(cleanup: Cleanup): string {
  if (cleanup === 'stop-completed')
    return 'Agents of a completed run stop after their idle notification. A failed, interrupted or stopped run keeps its agents live, and so does a chat you took over or one automatic continue is still deciding.';
  return 'On interruption, Stop or execution failure. Kept agents remain in ordinary session controls; attached agents keep their own lifecycle.';
}
