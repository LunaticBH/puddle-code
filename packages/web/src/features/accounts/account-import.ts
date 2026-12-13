import { supportsApplicationFeature, type AgentType } from '@puddle/shared';

/**
 * The add dialog's optional existing folder (K22). A host from 28.74 names the
 * agents whose accounts can be copied from one, each with its own example
 * folder. An older host says nothing, so the dialog keeps the field without an
 * example and the host refuses an import it cannot do.
 */
export const ACCOUNT_IMPORT_FEATURE = { major: 28, minor: 74 } as const;

export interface AccountImportCopy {
  /** Whether the dialog offers the existing-folder field at all. */
  offered: boolean;
  placeholder: string;
}

const FIELD = '(optional) existing config dir';

export function accountImportCopy(
  agent: Pick<AgentType, 'account_import'>,
  protocol: { major: number; minor: number } | null | undefined,
): AccountImportCopy {
  if (agent.account_import === undefined)
    return supportsApplicationFeature(protocol, ACCOUNT_IMPORT_FEATURE)
      ? { offered: false, placeholder: FIELD }
      : { offered: true, placeholder: FIELD };
  const example = agent.account_import.example;
  return {
    offered: true,
    placeholder: example === undefined ? FIELD : `${FIELD}, e.g. ${example}`,
  };
}
