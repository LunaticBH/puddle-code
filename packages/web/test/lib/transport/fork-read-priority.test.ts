import { expect, it } from 'vitest';
import { readPriority } from '../../../src/lib/transport/ssh-traffic';

// Chat pages and the move dialog's review queue with the session lists over
// SSH, so sidebar polls never hold them back. Everything else is unchanged.
it('queues chat pages and the move review with the session lists', () => {
  expect(readPriority('/api/sessions/abc/transcript?limit=40&before=7')).toBe('sessions');
  expect(readPriority('/api/sessions/abc/migrate/preflight?account_id=2&permissions=1')).toBe(
    'sessions',
  );
  expect(readPriority('/api/sessions/abc/peers')).toBe('sidebar');
  expect(readPriority('/api/sessions/abc/transcript/extra')).toBe('sidebar');
  expect(readPriority('/api/sessions?overview=list&fork_columns=1')).toBe('sessions');
  expect(readPriority('/api/sessions?project=p1')).toBe('restore');
  expect(readPriority('/api/projects/p1?overview=open&fork_columns=1')).toBe('restore');
});
