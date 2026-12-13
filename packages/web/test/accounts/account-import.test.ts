import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_IMPORT_FEATURE,
  accountImportCopy,
} from '../../src/features/accounts/account-import';

const current = { major: 28, minor: 74 };
const older = { major: 28, minor: 73 };

describe('the existing folder in the add dialog (K22, 28.74)', () => {
  it('shows the example folder of the agent', () => {
    expect(ACCOUNT_IMPORT_FEATURE).toEqual(current);
    expect(accountImportCopy({ account_import: { example: '~/.claude' } }, current)).toEqual({
      offered: true,
      placeholder: '(optional) existing config dir, e.g. ~/.claude',
    });
    expect(accountImportCopy({ account_import: {} }, current)).toEqual({
      offered: true,
      placeholder: '(optional) existing config dir',
    });
  });

  it('offers no folder for an agent a current host says imports nothing', () => {
    expect(accountImportCopy({}, current).offered).toBe(false);
  });

  it('keeps the folder, without an example, for a host that does not say', () => {
    // An older host lists no import support for any agent, and refuses an import itself.
    for (const protocol of [older, undefined, null])
      expect(accountImportCopy({}, protocol)).toEqual({
        offered: true,
        placeholder: '(optional) existing config dir',
      });
  });
});
