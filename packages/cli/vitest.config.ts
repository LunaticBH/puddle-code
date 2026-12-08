import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      // Tests always see shared source — never a stale dist build.
      '@puddle/shared/node/host-control': fileURLToPath(
        new URL('../shared/src/node/host-control.ts', import.meta.url),
      ),
      // Before '@puddle/shared/node', whose prefix would otherwise capture it.
      '@puddle/shared/node/platform': fileURLToPath(
        new URL('../shared/src/node/platform.ts', import.meta.url),
      ),
      '@puddle/shared/node': fileURLToPath(
        new URL('../shared/src/node/security.ts', import.meta.url),
      ),
      '@puddle/shared': fileURLToPath(new URL('../shared/src/index.ts', import.meta.url)),
    },
  },
  // Tunnel/daemon suites spawn and probe real child processes. Unbounded file
  // parallelism starves those children on CI and turns readiness deadlines
  // into cascading false failures, even though each file passes in isolation.
  test: {
    include: ['test/**/*.test.ts'],
    name: 'cli',
    testTimeout: 20000,
    hookTimeout: 60000,
    // No test may leave a process running or reach the real profile
    // (shared/test/helpers/process-guard). Off Windows the global setup does
    // nothing and the setup file only runs the teardowns helpers register.
    globalSetup: ['../shared/test/helpers/process-guard/profile-run.global.ts'],
    setupFiles: ['../shared/test/helpers/process-guard/setup.ts'],
  },
});
