// Where a browser check writes a screenshot it keeps for a person to look at:
// SCREENSHOT_DIR when set, else /private/tmp (macOS, where these checks began), else
// the operating system's temporary folder.
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const folder =
  process.env.SCREENSHOT_DIR || (existsSync('/private/tmp') ? '/private/tmp' : tmpdir());

/** The full path for a screenshot file named `name`. */
export function screenshotPath(name) {
  return join(folder, name);
}
