import { expect, it } from 'vitest';
import { RuntimeTitles } from '../../../src/runtime/state/titles.js';

it('captures de-animated titles split at every byte boundary, including the terminator', () => {
  for (const code of [0, 1, 2]) {
    for (const end of ['\u0007', '\u001b\\']) {
      const sequence = `\u001b]${code};⠋ a   useful title${end}`;
      for (let i = 1; i < sequence.length; i++) {
        const titles = new RuntimeTitles();
        expect(titles.read(`ordinary text${sequence.slice(0, i)}`)).toBeNull();
        expect(titles.read(sequence.slice(i) + 'ordinary text')).toBe('a useful title');
        expect(titles.read(`\u001b]${code};⠙ a useful title${end}`)).toBeNull();
      }
    }
  }
});

it('bounds partial titles, ignores empty/non-title OSCs and resets deduplication at a native switch', () => {
  const titles = new RuntimeTitles();
  expect(titles.read('\u001b]0;first\u0007\u001b]2;second\u0007')).toBe('second');
  expect(titles.read('\u001b]0;\u0007\u001b]52;ignored\u0007')).toBeNull();
  expect(titles.read('\u001b]0;' + 'x'.repeat(4096))).toBeNull();
  expect(titles.read('tail\u0007')).toBeNull();
  expect(titles.read('\u001b]0;half a')).toBeNull();
  titles.reset();
  expect(titles.read(' title\u0007')).toBeNull();
  expect(titles.read('\u001b]0;second\u0007')).toBe('second');
  expect(titles.read('\u001b]0;' + 'x'.repeat(200) + '\u0007')).toBe('x'.repeat(80));
});

it('never reports the title Windows ConPTY sets by itself, and reports it elsewhere', () => {
  const own = '\u001b]0;C:\\Program Files\\nodejs\\node.exe\u0007';
  const windows = new RuntimeTitles('win32');
  expect(windows.read(own)).toBeNull();
  expect(windows.read('\u001b]0;claude: fix the build\u0007')).toBe('claude: fix the build');
  // POSIX keeps every title, as before.
  expect(new RuntimeTitles('linux').read(own)).toBe('C:\\Program Files\\nodejs\\node.exe');
});

// K25: Windows titles a new console with the program it started, in whatever
// spelling that program was launched by (seen on 2026-12-13 as codex.exe's
// full path). That title names no session, so it never becomes one.
it('never reports the launched program’s own path on Windows, and reports it elsewhere', () => {
  const program = 'C:/Users/u/tools/codex-cli/bin/codex.exe';
  const windows = new RuntimeTitles('win32', () => program);
  expect(windows.read(`\u001b]0;${program}\u0007`)).toBeNull();
  expect(windows.read('\u001b]0;c:\\USERS\\u\\tools\\codex-cli\\bin\\CODEX.EXE\u0007')).toBeNull();
  expect(windows.read(`\u001b]2;"${program}"\u0007`)).toBeNull();
  expect(
    windows.read('\u001b]0;\\\\?\\C:\\Users\\u\\tools\\codex-cli\\bin\\codex.exe\u0007'),
  ).toBeNull();
  // Any other title is kept, as before: a thread name, or another program's path.
  expect(windows.read('\u001b]0;Fix the build\u0007')).toBe('Fix the build');
  expect(windows.read('\u001b]0;C:/Users/u/other/codex.exe\u0007')).toBe(
    'C:/Users/u/other/codex.exe',
  );
  // POSIX keeps every title, the program's path included.
  const posix = new RuntimeTitles('linux', () => '/usr/local/bin/codex');
  expect(posix.read('\u001b]0;/usr/local/bin/codex\u0007')).toBe('/usr/local/bin/codex');
  // Before a program is known nothing more is dropped.
  const unknown = new RuntimeTitles('win32', () => null);
  expect(unknown.read(`\u001b]0;${program}\u0007`)).toBe(program);
});

// Seen live on 2026-12-14: the test's codex.exe path had 107 characters, and
// the title was cut to 80 before either check compared it, so it got through.
it('drops a Windows program or console path longer than the stored title', () => {
  const program =
    'C:\\Users\\u\\puddle-accept-runs\\tools\\codex-cli-0.177.4\\node_modules\\@openai\\codex\\bin\\codex.exe';
  expect(program.length).toBeGreaterThan(80);
  const windows = new RuntimeTitles('win32', () => program);
  expect(windows.read(`\u001b]0;${program}\u0007`)).toBeNull();
  expect(windows.read(`\u001b]0;${program.replace(/\\/g, '/')}\u0007`)).toBeNull();
  // Another program's long path is still the console's own title.
  const host = new RuntimeTitles('win32', () => null);
  expect(host.read(`\u001b]0;${program.replace('codex.exe', 'helper.exe')}\u0007`)).toBeNull();
  // A long ordinary title is still kept, cut as before.
  const long = 'a useful title '.repeat(10).trim();
  expect(windows.read(`\u001b]0;${long}\u0007`)).toBe(long.slice(0, 80));
  // POSIX keeps it, cut as before.
  expect(new RuntimeTitles('linux', () => program).read(`\u001b]0;${program}\u0007`)).toBe(
    program.slice(0, 80),
  );
});
