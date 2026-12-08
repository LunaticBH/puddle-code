import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { RepoStore } from '../../src/db/stores/repos.js';
import type { SessionStore } from '../../src/db/stores/sessions.js';
import { NO_SESSION } from '../../src/http/routes/worktrees/worktree-shared.js';
import { clearLatexDiscoveryCache, discoverLatexToolchain } from '../../src/latex/discovery.js';
import { LatexProvider } from '../../src/latex/provider.js';

const windows = process.platform === 'win32';
/** The host's own TeX, found as the daemon finds it (TinyTeX on the development machine). */
const tex = windows ? discoverLatexToolchain() : null;
const latexmk = tex?.paths.latexmk;

const roots: string[] = [];
afterEach(() => {
  clearLatexDiscoveryCache();
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

function source(text: string): string {
  const root = mkdtempSync(join(tmpdir(), 'puddle-tex-real-'));
  roots.push(root);
  writeFileSync(join(root, 'paper.tex'), text);
  return root;
}

/**
 * A real build with the host's TeX on Windows: latexmk found through PATHEXT
 * and the default install folders, run hidden with backslash paths. Windows
 * only (POSIX builds are covered by CI's TeX), and skipped where no latexmk
 * with a Perl to run it is installed.
 */
describe.runIf(windows)('LaTeX on a Windows host', () => {
  it.skipIf(!latexmk)(
    'builds a document with latexmk (skipped: no latexmk with Perl on this host)',
    async () => {
      const root = source(
        '\\documentclass{article}\n\\begin{document}\nHello from Puddle.\n\\end{document}\n',
      );
      const provider = new LatexProvider({
        sessions: {} as SessionStore,
        repos: {} as RepoStore,
      });
      const built = await provider.run({ session: NO_SESSION, root, path: 'paper.tex' });
      const pdf = built.artifacts.find((artifact) => artifact.media_type === 'application/pdf');
      expect(pdf).toBeDefined();
      expect(existsSync(join(pdf!.file.root, pdf!.file.path))).toBe(true);
      expect(built.dependencies).toContain(join(root, 'paper.tex'));
    },
    120_000,
  );

  it.skipIf(!latexmk)(
    'reports a TeX error as a source diagnostic (skipped: no latexmk with Perl on this host)',
    async () => {
      const root = source(
        '\\documentclass{article}\n\\begin{document}\n\\undefinedcommand\n\\end{document}\n',
      );
      const provider = new LatexProvider({
        sessions: {} as SessionStore,
        repos: {} as RepoStore,
      });
      await expect(
        provider.run({ session: NO_SESSION, root, path: 'paper.tex' }),
      ).rejects.toMatchObject({
        code: 'latex_compile_failed',
        details: {
          diagnostics: expect.arrayContaining([
            expect.objectContaining({ line: 3, severity: 'error' }),
          ]),
        },
      });
    },
    120_000,
  );
});
