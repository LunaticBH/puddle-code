import { describe, expect, it } from 'vitest';
import { embeddedFileTarget } from '../../../src/features/terminal/links/embedded-file';

describe('OSC 8 file targets', () => {
  it.each(['file://', 'file://localhost', 'file://build.example'])(
    'resolves %s on the session host with one decoding pass',
    (prefix) => {
      expect(
        embeddedFileTarget(prefix + '/結果/Full%20PDF%23%2520.pdf#L12C3', 'BUILD.EXAMPLE'),
      ).toEqual({ path: '/結果/Full PDF#%20.pdf', line: 12, column: 3 });
    },
  );

  it('preserves encoded characters that have special meaning in a terminal or URL', () => {
    expect(embeddedFileTarget('file:///tmp/%20!%09%0A%5C%3F%23%3A12')).toEqual({
      path: '/tmp/ !\t\n\\?#:12',
    });
  });

  it.each([
    'file://other.example/tmp/doc',
    'file://user@build.example/tmp/doc',
    'file:relative',
    'file:////other/share',
    'file:///tmp/%2Fshare',
    'file:///tmp/%00doc',
    'file:///tmp/bad%',
    'file:///tmp/doc?path=elsewhere',
    'file:///tmp/doc#L0',
    'javascript:alert(1)',
  ])('ignores unsupported target %s', (uri) => {
    expect(embeddedFileTarget(uri, 'build.example')).toBeNull();
  });
});
