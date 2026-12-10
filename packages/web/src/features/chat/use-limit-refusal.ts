import { useSyncExternalStore } from 'react';
import { limitRefusalOf, subscribeLimitRefusals, type LimitRefusal } from './limit-refusal';

/** The newest reason automatic continue gave for not moving this session (28.67). */
export function useLimitRefusal(session: string): LimitRefusal | null {
  return useSyncExternalStore(
    subscribeLimitRefusals,
    () => limitRefusalOf(session),
    () => null,
  );
}
