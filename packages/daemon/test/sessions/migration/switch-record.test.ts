import { afterEach, describe, expect, it } from 'vitest';
import { FORK_SCHEMA_VERSION } from '../../../src/db/fork/migrations/index.js';
import {
  encodeSwitchRecord,
  fenceRefused,
  parseSwitchRecord,
  writeSwitchRecord,
} from '../../../src/sessions/migration/switch-record.js';
import { ApiError } from '../../../src/http/errors.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';

/**
 * The switch record (fork migration F16, account switching K26.4): one
 * bounded JSON column beside the continue message, written with the stop
 * request and cleared by the launch that consumes or drops that message.
 */

const REF = '11111111-2222-4333-8444-555555555555';
type Fixture = ReturnType<typeof runtimeDatabase>;
const open: Fixture[] = [];
afterEach(async () => {
  for (const f of open.splice(0)) {
    await f.reconciler.close();
    f.db.close();
  }
});
function setup() {
  const f = runtimeDatabase('interactive');
  open.push(f);
  return f;
}
const fields = { runtime: 'runtime-1', ref: REF, from: 1, to: 2 };

describe('fork migration F16', () => {
  it('adds the column on a fresh database, past the legacy range', () => {
    const f = setup();
    expect(FORK_SCHEMA_VERSION).toBe(16);
    const columns = f.db.prepare('SELECT name FROM pragma_table_info(?)').pluck().all('sessions');
    expect(columns).toContain('continue_switch');
    // Never on the wire.
    expect(f.sessions.get(f.session.id)).not.toHaveProperty('continue_switch');
  });
});

describe('the switch record', () => {
  it('is bounded and strict', () => {
    const text = encodeSwitchRecord({ ...fields, mark: 3, at: new Date().toISOString() });
    expect(parseSwitchRecord(text)).toMatchObject(fields);
    expect(parseSwitchRecord('{"runtime":null}')).toBeNull();
    expect(parseSwitchRecord(`${text.slice(0, -1)},"extra":1}`)).toBeNull();
    expect(parseSwitchRecord('x'.repeat(600))).toBeNull();
    expect(() =>
      encodeSwitchRecord({
        ...fields,
        ref: 'r'.repeat(300),
        mark: 0,
        at: new Date().toISOString(),
      }),
    ).toThrow();
  });

  it('is written with its message, consumed with it, and never outlives it', () => {
    const f = setup();
    const id = f.session.id;
    f.events.record(id, 'killed');
    const text = writeSwitchRecord(f.sessions, id, fields, 'go on');
    expect(parseSwitchRecord(f.sessions.switchRecord(id))?.mark).toBe(f.sessions.eventMark(id));
    expect(f.sessions.pendingContinue(id)).toBe('go on');
    expect(f.sessions.switchRecords()).toEqual([{ id, record: text }]);
    // The launch that sends the message consumes both in one statement.
    expect(f.sessions.takeContinue(id, 'go on')).toBe(true);
    expect(f.sessions.switchRecord(id)).toBeNull();

    // A launch that drops the message drops the record, even with no message.
    writeSwitchRecord(f.sessions, id, fields, undefined);
    expect(f.sessions.pendingContinue(id)).toBeNull();
    f.sessions.clearContinue(id);
    expect(f.sessions.switchRecord(id)).toBeNull();

    // Archiving drops both.
    writeSwitchRecord(f.sessions, id, fields, 'go on');
    f.sessions.setStatus(id, 'archived');
    expect(f.sessions.switchRecord(id)).toBeNull();
    expect(f.sessions.pendingContinue(id)).toBeNull();
    // And an archived session takes none.
    expect(() => writeSwitchRecord(f.sessions, id, fields, 'go on')).toThrow();
  });

  it('is ended only as the exact record, with or without its message', () => {
    const f = setup();
    const id = f.session.id;
    const first = writeSwitchRecord(f.sessions, id, fields, 'go on');
    expect(f.sessions.clearSwitch(id, 'other', false)).toBe(false);
    expect(f.sessions.clearSwitch(id, first, true)).toBe(true);
    expect(f.sessions.pendingContinue(id)).toBe('go on');
    const second = writeSwitchRecord(f.sessions, id, fields, 'again');
    expect(f.sessions.clearSwitch(id, second, false)).toBe(true);
    expect(f.sessions.pendingContinue(id)).toBeNull();
  });

  it('turns into a kept message at Shut down (K26.11)', () => {
    const f = setup();
    writeSwitchRecord(f.sessions, f.session.id, fields, 'go on');
    expect(f.sessions.keepSwitchMessages()).toBe(1);
    expect(f.sessions.switchRecord(f.session.id)).toBeNull();
    expect(f.sessions.pendingContinue(f.session.id)).toBe('go on');
  });

  it("is written in the stop request's transaction, so a refused request writes nothing", () => {
    const f = setup();
    const id = f.session.id;
    const segment = f.binding.active_segment_id!;
    f.db
      .prepare("UPDATE runtime_bindings SET state = 'running' WHERE runtime_id = ?")
      .run(f.binding.runtime_id);
    // A refused record refuses the stop.
    expect(() =>
      f.runtimes.requestStop(f.binding.runtime_id, id, segment, () => {
        throw new Error('refused');
      }),
    ).toThrow('refused');
    expect(f.runtimes.stopRequested(f.binding.runtime_id)).toBe(false);
    // A refused stop writes no record.
    expect(() =>
      f.runtimes.requestStop(f.binding.runtime_id, id, 'other-segment', () =>
        writeSwitchRecord(f.sessions, id, fields, 'go on'),
      ),
    ).toThrow();
    expect(f.sessions.switchRecord(id)).toBeNull();
    f.runtimes.requestStop(f.binding.runtime_id, id, segment, () =>
      writeSwitchRecord(f.sessions, id, fields, 'go on'),
    );
    expect(f.runtimes.stopRequested(f.binding.runtime_id)).toBe(true);
    expect(f.sessions.pendingContinue(id)).toBe('go on');
  });

  it("names Shut down's launch fence", () => {
    expect(fenceRefused(ApiError.conflict('host_shutting_down', 'x'))).toBe(true);
    expect(fenceRefused(ApiError.conflict('session_changed', 'x'))).toBe(false);
  });
});
