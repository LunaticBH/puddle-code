import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicPrivateJson } from '@puddle/shared/node';
import { AdapterRegistry } from '../../src/agents/registry.js';
import { RuntimeHost } from '../../src/runtime/host.js';
import { takeOwnerEntryJob } from '../../src/runtime/lifecycle/lifetime.js';
import { readRuntimeJson, runtimeDirectory } from '../../src/runtime/ownership/storage.js';
import { RuntimeJournal } from '../../src/runtime/state/journal.js';
import { RuntimeLimitState } from '../../src/runtime/state/limit.js';
import {
  runtimeTestAdapter,
  runtimePresetTestAdapter,
  runtimeTerminalTestAdapter,
  runtimeClaudeEnvTestAdapter,
} from './runtime-test-adapter.js';
import { runtimeMigrationTestAdapter } from './runtime-migration-adapter.js';
import { runtimeContinueTestAdapter } from './runtime-continue-adapter.js';
import { startIdleProbe } from './idle-probe.js';

const args = process.argv.slice(2);
// As the real entry (runtime/index.ts): a Windows host-session owner reads its
// job before it starts any child. A launch it cannot read is left to
// RuntimeHost.start to refuse, as before.
let launch: unknown = null;
try {
  launch = readRuntimeJson(join(runtimeDirectory(args[1]!, args[3]!), 'launch.json'));
} catch {
  // Refused below.
}
await takeOwnerEntryJob(launch);
// The fixture records host.limitCondition() after every change, so tests can
// read the condition even after the owner process has exited.
let started: RuntimeHost | null = null;
for (const method of ['reached', 'clear'] as const) {
  const original = RuntimeLimitState.prototype[method] as (
    this: RuntimeLimitState,
    ...rest: unknown[]
  ) => void;
  Object.defineProperty(RuntimeLimitState.prototype, method, {
    configurable: true,
    writable: true,
    value: function (this: RuntimeLimitState, ...rest: unknown[]) {
      const before = JSON.stringify(this.get());
      original.apply(this, rest);
      const condition = started?.limitCondition() ?? this.get();
      if (JSON.stringify(condition) === before) return;
      try {
        atomicPrivateJson(join(args[1]!, 'limit-condition.json'), { condition });
      } catch {
        // A test home removed during shutdown must not disturb the owner.
      }
    },
  });
}
// Installed-default tests stage this fixture inside an immutable release tree.
const versionFile = join(dirname(fileURLToPath(import.meta.url)), '..', 'VERSION');
const host = await RuntimeHost.start(
  args[1]!,
  args[3]!,
  existsSync(versionFile) ? readFileSync(versionFile, 'utf8').trim() : 'runtime-test',
  new AdapterRegistry([
    runtimeTestAdapter,
    runtimePresetTestAdapter,
    runtimeTerminalTestAdapter,
    runtimeClaudeEnvTestAdapter,
    runtimeMigrationTestAdapter,
    runtimeContinueTestAdapter,
  ]),
);
started = host;
// The idle cost harness (peer agents X23) reads this owner's own figures.
startIdleProbe(args[1]!, `owner-${args[3]!}`);
// Deterministically yield journal admission after the fixture controller's
// command has entered the host. No gate exists in ordinary fixture runs.
const flush = RuntimeJournal.prototype.flush;
RuntimeJournal.prototype.flush = async function () {
  const gate = join(args[1]!, 'journal-admission-gate.json');
  if (existsSync(gate)) {
    const wanted = JSON.parse(readFileSync(gate, 'utf8')) as { command: number };
    if (host.state().command_cursor >= wanted.command) {
      atomicPrivateJson(join(args[1]!, 'journal-admission-entered.json'), {
        command: host.state().command_cursor,
      });
      while (existsSync(gate)) await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
  return flush.call(this);
};
// As the production entry point does: SIGTERM may leave reboot evidence.
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, () => {
    void host.stopForSignal(signal).then(() => process.exit(0));
  });
