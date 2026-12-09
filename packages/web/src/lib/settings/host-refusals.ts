import { ApiError } from '../transport/api';
import { SYNC_GROUPS } from './settings-sync-manifest';

/**
 * Synced profile settings one host may refuse for itself (SPEC §11). A Windows host refuses a
 * continue message its resume launch could not carry, which a Linux or macOS host accepts. Such a
 * refusal must not drop the other keys of a sync patch, and must not make this window write its
 * own old value back over the shared store. Key → the refusal's error code.
 */
const HOST_REFUSABLE: Readonly<Record<string, string>> = {
  autoContinueTemplate: 'invalid_continue_prompt',
};

/** A synced value this host refused, and the value this host held when it refused it. */
export interface HeldField {
  key: string;
  incoming: unknown;
  local: unknown;
}

type Patch = Record<string, unknown>;

/** The host-specific key a failed settings patch was refused for, or null for any other failure. */
export function refusedField(patch: Patch, error: unknown): string | null {
  if (!(error instanceof ApiError)) return null;
  for (const [key, code] of Object.entries(HOST_REFUSABLE)) {
    if (error.code === code && key in patch) return key;
  }
  return null;
}

/**
 * Send a settings patch. When this host refuses one host-specific key, report it and send the
 * other keys once more without it. Any other failure goes to `onError` as before.
 */
export function patchSkippingRefused(
  send: (patch: Patch, onError: (error: unknown) => void) => void,
  patch: Patch,
  onRefused: (key: string, error: unknown) => void,
  onError?: (error: unknown) => void,
): void {
  send(patch, (error) => {
    const key = refusedField(patch, error);
    if (key === null) {
      onError?.(error);
      return;
    }
    onRefused(key, error);
    const rest = Object.fromEntries(Object.entries(patch).filter(([k]) => k !== key));
    if (Object.keys(rest).length > 0) send(rest, (e) => onError?.(e));
  });
}

/**
 * The export document with the store's value kept for each held field, while this host still
 * holds the value it had when it refused. A local edit since then is exported as usual.
 */
export function holdRefused(
  doc: Record<string, Record<string, unknown>>,
  held: readonly HeldField[],
  profileSettings: Record<string, unknown>,
): Record<string, Record<string, unknown>> {
  if (held.length === 0) return doc;
  const out = { ...doc };
  for (const field of held) {
    if (JSON.stringify(profileSettings[field.key]) !== JSON.stringify(field.local)) continue;
    const group = SYNC_GROUPS.find((g) => g.fields.some((f) => f.key === field.key));
    if (!group || !out[group.id]) continue;
    out[group.id] = { ...out[group.id], [field.key]: field.incoming };
  }
  return out;
}
