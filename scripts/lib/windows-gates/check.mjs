/**
 * The rule for a Windows gate list (docs/acceptance/host/windows-native.md): the
 * test files of one project known to pass on Windows, one repository-relative
 * path per line, sorted by code unit, each listed once, each an existing test
 * file under the list's own directory. An empty list is allowed. Lists only
 * grow: a file leaves with a dated deviation in the acceptance document,
 * which this check cannot see.
 */

/**
 * Problems in one list, each `{ line, message }` (line 0 for the whole
 * file). `exists` says whether a repository-relative path names a file.
 * `root` is the repository-relative directory every entry must lie under.
 */
export function checkGateList(text, { root, exists }) {
  const problems = [];
  if (text.includes('\r')) problems.push({ line: 0, message: 'has a carriage return (LF only)' });
  if (text !== '' && !text.endsWith('\n'))
    problems.push({ line: 0, message: 'does not end with a newline' });
  const lines = text === '' ? [] : text.replace(/\r/g, '').replace(/\n$/, '').split('\n');
  const seen = new Set();
  let previous = null;
  lines.forEach((entry, index) => {
    const line = index + 1;
    if (entry === '') {
      problems.push({ line, message: 'is blank' });
      return;
    }
    if (entry !== entry.trim()) problems.push({ line, message: 'has surrounding white space' });
    if (entry.includes('\\')) problems.push({ line, message: 'uses a backslash (use /)' });
    if (!entry.startsWith(`${root}/`)) problems.push({ line, message: `is not under ${root}/` });
    if (!/\.test\.(?:ts|tsx|mts|js|mjs)$/.test(entry))
      problems.push({ line, message: 'is not a test file' });
    if (seen.has(entry)) problems.push({ line, message: `repeats ${entry}` });
    seen.add(entry);
    if (previous !== null && entry < previous)
      problems.push({ line, message: `is out of order (after ${previous})` });
    previous = entry;
    if (!exists(entry)) problems.push({ line, message: `names a missing file: ${entry}` });
  });
  return problems;
}
