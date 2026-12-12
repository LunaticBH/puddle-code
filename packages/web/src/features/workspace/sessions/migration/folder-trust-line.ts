import { supportsApplicationFeature, type MigrationFolderTrust } from '@puddle/shared';

/**
 * From 28.70 the preflight says, for a named target, whether the agent there
 * asks whether to trust the session's folder (SPEC §5, "Folder trust"). An
 * older host sends nothing, so the dialog says nothing about it there.
 */
export const FOLDER_TRUST_FEATURE = { major: 28, minor: 70 } as const;

export function folderTrustSupported(
  protocol: { major: number; minor: number } | undefined,
): boolean {
  return supportsApplicationFeature(protocol, FOLDER_TRUST_FEATURE);
}

export interface FolderTrustLine {
  /** `asks` is a warning. `unknown` keeps the line's room empty while the preflight cannot say. */
  state: MigrationFolderTrust | 'unknown';
  text: string;
}

/**
 * The dialog's folder trust line. Only Claude Code has the question today, so
 * any other agent gets no line and no reserved room, decided before any read
 * (K16 review). `answered` means a review is held, from this opening or kept
 * from the last one: its `trust` comes with it. A Claude review without an
 * outlook (the host could not say) keeps the room empty, so the dialog never
 * shrinks after it opened.
 */
export function folderTrustLine(input: {
  agent: string | null;
  source: string;
  target: string;
  supported: boolean;
  answered: boolean;
  trust: MigrationFolderTrust | undefined;
}): FolderTrustLine | null {
  if (!input.supported || input.agent !== 'claude-code') return null;
  switch (input.answered ? input.trust : undefined) {
    case 'asks':
      return {
        state: 'asks',
        text: `Claude Code will ask on ${input.target} whether to trust this folder, and the chat waits in the terminal until it is answered.`,
      };
    case 'carried':
      return {
        state: 'carried',
        text: `Your answer on ${input.source} that this folder is trusted goes with the chat, so Claude Code does not ask on ${input.target}.`,
      };
    case 'trusted':
      return {
        state: 'trusted',
        text: `Claude Code on ${input.target} already trusts this folder.`,
      };
    default:
      return { state: 'unknown', text: '' };
  }
}
