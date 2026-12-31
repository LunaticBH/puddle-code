import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { hostReleaseCapabilities } from '@puddle/shared';
import { atomicPrivateJson } from '@puddle/shared/node';
import { DATABASE_SCHEMA_VERSION } from '../../../../src/db/migrations/index.js';
import {
  BUILD_DATABASE_SCHEMA,
  legacySchema,
  type ReleaseCeiling,
} from '../../../../src/db/fork/compare.js';
import { FORK_APPLICATION_BASE, LEGACY_CEILING } from '../../../../src/db/fork/counters.js';
import { FORK_SCHEMA_VERSION } from '../../../../src/db/fork/migrations/index.js';
import { RuntimeClient } from '../../../../src/runtime/transport/client.js';
import {
  readRuntimeController,
  runtimeDirectory,
} from '../../../../src/runtime/ownership/storage.js';
import {
  HostUpdateCheckpointWriter,
  readHostUpdateCheckpoint,
} from '../../../../src/updates/checkpoints/store.js';
import { inspectRecoveryDatabase } from '../../../../src/updates/recovery/restart/database.js';
import { acceptedCheckpointUpdate } from '../../../helpers/update-checkpoint.js';
import { runtimeDatabase } from '../../../helpers/runtime-database.js';
import { clients, launchOwner, terminal, waitForOwner } from '../../../helpers/runtime-fixture.js';

async function fixture() {
  const f = runtimeDatabase();
  const owner = launchOwner(f.home, f.binding.runtime_id);
  await waitForOwner(owner, f.directory);
  const client = await RuntimeClient.open(f.home, f.launch, f.controller.record);
  clients.push(client);
  await f.reconciler.attach(f.binding.runtime_id, client);
  const accepted = acceptedCheckpointUpdate(f.home);
  new HostUpdateCheckpointWriter({ ...f, version: '0.4.0' }, accepted.reference).commit(
    f.controller.record,
  );
  const checkpoint = readHostUpdateCheckpoint(f.home, accepted.operation.id);
  return {
    ...f,
    client,
    checkpoint,
    candidate: hostReleaseCapabilities('0.4.0', DATABASE_SCHEMA_VERSION),
    // The candidate's FORK_CAPABILITIES.json pair (docs/roadmap/upstream-merge.md 1.6).
    ceiling: { kind: 'pair', ...BUILD_DATABASE_SCHEMA } as ReleaseCeiling | null,
    async close() {
      await f.reconciler.close();
      client.close();
      f.db.close();
    },
  };
}

it('reads current committed runtime bindings without changing application storage, controller or live shell', async () => {
  const f = await fixture();
  try {
    const before = readFileSync(f.paths.dbFile);
    const controller = readRuntimeController(f.home);
    const pid = terminal(f.client.state!).pid!;
    const result = await inspectRecoveryDatabase(
      f.home,
      f.candidate,
      f.checkpoint,
      undefined,
      f.ceiling,
    );
    expect(result.schema).toEqual(BUILD_DATABASE_SCHEMA);
    expect(result.inventory).toMatch(/^[a-f0-9]{64}$/);
    expect(readRuntimeController(f.home)).toEqual(controller);
    expect(readFileSync(f.paths.dbFile)).toEqual(before);
    process.kill(pid, 0);
    expect(terminal(f.client.state!).pid).toBe(pid);
  } finally {
    await f.close();
  }
});

it('sees committed WAL migrations instead of treating the main database file as the current schema', async () => {
  const f = await fixture();
  try {
    f.db.pragma('wal_autocheckpoint = 0');
    f.db.pragma(`user_version = ${DATABASE_SCHEMA_VERSION + 1}`);
    const main = readFileSync(f.paths.dbFile);
    const wal = readFileSync(`${f.paths.dbFile}-wal`);
    await expect(
      inspectRecoveryDatabase(f.home, f.candidate, f.checkpoint, undefined, f.ceiling),
    ).rejects.toThrow('Current database schema');
    expect(readFileSync(f.paths.dbFile)).toEqual(main);
    expect(readFileSync(`${f.paths.dbFile}-wal`)).toEqual(wal);
  } finally {
    await f.close();
  }
});

it('includes runtime launches recorded after the original shutdown checkpoint', async () => {
  const f = await fixture();
  try {
    const session = f.sessions.create({ ...f.session, id: randomUUID() });
    const launch = {
      ...f.launch,
      identity: {
        ...f.launch.identity,
        runtime_id: randomUUID(),
        incarnation: randomUUID(),
        launch_id: randomUUID(),
        session_id: session.id,
      },
    };
    const directory = runtimeDirectory(f.home, launch.identity.runtime_id);
    atomicPrivateJson(join(directory, 'launch.json'), launch);
    f.runtimes.prepare({
      identity: launch.identity,
      build: 'newer-runtime',
      protocol: { major: 99, minor: 0 },
      releasePath: directory,
    });
    await expect(
      inspectRecoveryDatabase(f.home, f.candidate, f.checkpoint, undefined, f.ceiling),
    ).rejects.toThrow('cannot adopt a current runtime');
    process.kill(terminal(f.client.state!).pid!, 0);
  } finally {
    await f.close();
  }
});

it.each(['protocol', 'cursor', 'identity', 'unknown-directory'])(
  'refuses current runtime %s changes which the old checkpoint cannot authorise',
  async (change) => {
    const f = await fixture();
    try {
      if (change === 'protocol')
        f.db
          .prepare('UPDATE runtime_bindings SET protocol_major = 99 WHERE runtime_id = ?')
          .run(f.binding.runtime_id);
      if (change === 'cursor')
        f.db
          .prepare('UPDATE runtime_bindings SET event_cursor = -1 WHERE runtime_id = ?')
          .run(f.binding.runtime_id);
      if (change === 'identity')
        f.db
          .prepare('UPDATE runtime_bindings SET incarnation = ? WHERE runtime_id = ?')
          .run(randomUUID(), f.binding.runtime_id);
      if (change === 'unknown-directory')
        mkdirSync(join(f.home, 'runtimes', randomUUID()), { mode: 0o700 });
      await expect(
        inspectRecoveryDatabase(f.home, f.candidate, f.checkpoint, undefined, f.ceiling),
      ).rejects.toThrow();
      process.kill(terminal(f.client.state!).pid!, 0);
    } finally {
      await f.close();
    }
  },
);

// docs/roadmap/upstream-merge.md 1.6: restart recovery reads both counters
// read-only, never migrates and never bridges. A legacy file is classified and
// compared as its pair. A bridged file has the same schema as the legacy file
// it came from, so rewriting its two header words back makes a legacy file once the columns
// of upstream's migrations above 52, which no legacy file has, are dropped.
const UPSTREAM_ABOVE_LEGACY_BASE = [
  ['accounts', 'command_flags'], // 053
  ['sessions', 'last_prompt_at'], // 054
  ['agent_conversations', 'native_last_prompt_at'], // 055
  ['runtime_bindings', 'reboot_resume_boot_id'], // 056
] as const;

it('reads a legacy single-counter file as its pair without bridging or copying it', async () => {
  const f = await fixture();
  try {
    f.db.pragma('wal_autocheckpoint = 0');
    f.db.exec('DROP INDEX idx_runtime_reboot_resume'); // 056
    for (const [table, column] of UPSTREAM_ABOVE_LEGACY_BASE)
      f.db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    f.db.pragma('application_id = 0');
    f.db.pragma(`user_version = ${LEGACY_CEILING}`);
    const main = readFileSync(f.paths.dbFile);
    const wal = readFileSync(`${f.paths.dbFile}-wal`);
    const { fork_schema_version: _fork, ...daemon } = f.checkpoint.daemon;
    const legacy = { ...f.checkpoint, daemon: { ...daemon, schema_version: LEGACY_CEILING } };
    const result = await inspectRecoveryDatabase(f.home, f.candidate, legacy, undefined, f.ceiling);
    expect(result.schema).toEqual(legacySchema(LEGACY_CEILING));
    // A pre-merge candidate states 67 alone, and reads this legacy file itself.
    await expect(
      inspectRecoveryDatabase(f.home, f.candidate, legacy, undefined, {
        kind: 'single',
        version: LEGACY_CEILING,
      }),
    ).resolves.toMatchObject({ schema: legacySchema(LEGACY_CEILING) });
    expect(readFileSync(f.paths.dbFile)).toEqual(main);
    expect(readFileSync(`${f.paths.dbFile}-wal`)).toEqual(wal);
    expect(existsSync(`${f.paths.dbFile}.before-fork-track-${LEGACY_CEILING}`)).toBe(false);
  } finally {
    await f.close();
  }
});

it.each([
  ['a newer fork counter in the log', 'fork'],
  ['a pre-merge candidate on a bridged file', 'pre-merge'],
  ['a candidate without database metadata', 'unknown'],
] as const)('refuses %s without changing the file', async (_case, failure) => {
  const f = await fixture();
  try {
    f.db.pragma('wal_autocheckpoint = 0');
    if (failure === 'fork')
      f.db.pragma(`application_id = ${FORK_APPLICATION_BASE + FORK_SCHEMA_VERSION + 1}`);
    const main = readFileSync(f.paths.dbFile);
    const ceiling: ReleaseCeiling | null =
      failure === 'pre-merge'
        ? { kind: 'single', version: LEGACY_CEILING }
        : failure === 'unknown'
          ? null
          : f.ceiling;
    await expect(
      inspectRecoveryDatabase(f.home, f.candidate, f.checkpoint, undefined, ceiling),
    ).rejects.toThrow();
    expect(readFileSync(f.paths.dbFile)).toEqual(main);
  } finally {
    await f.close();
  }
});
