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
  /** `asks` is a warning. `unknown` keeps the line's room empty until the preflight answers. */
  state: MigrationFolderTrust | 'unknown';
  text: string;
}

/**
 * The dialog's folder trust line. Only Claude Code has the question today, so
 * any other agent is named plainly. `answered` means a review is held, from
 * this opening or kept from the last one: its `trust` comes with it.
 */
export function folderTrustLine(input: {
  agent: string | null;
  source: string;
  target: string;
  supported: boolean;
  answered: boolean;
  trust: MigrationFolderTrust | undefined;
}): FolderTrustLine | null {
  if (!input.supported) return null;
  if (!input.answered) return { state: 'unknown', text: '' };
  const agent = input.agent === 'claude-code' ? 'Claude Code' : 'The agent';
  switch (input.trust) {
    case 'asks':
      return {
        state: 'asks',
        text: `${agent} will ask on ${input.target} whether to trust this folder, and the chat waits in the terminal until it is answered.`,
      };
    case 'carried':
      return {
        state: 'carried',
        text: `Your answer on ${input.source} that this folder is trusted goes with the chat, so ${agent === 'The agent' ? 'the agent' : agent} does not ask on ${input.target}.`,
      };
    case 'trusted':
      return {
        state: 'trusted',
        text: `${agent} on ${input.target} already trusts this folder.`,
      };
    default:
      // The agent has no such question.
      return null;
  }
}
