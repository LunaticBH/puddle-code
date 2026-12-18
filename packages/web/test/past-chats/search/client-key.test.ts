import { describe, expect, it } from 'vitest';
import { historySearchQuerySchema } from '@puddle/shared';
import { newClientKey } from '../../../src/features/past-chats/search/client-key';

describe('the search client key (memory and history M11a)', () => {
  it('is 22 characters of the URL-safe alphabet, and the route accepts it', () => {
    const keys = new Set<string>();
    for (let i = 0; i < 1000; i += 1) {
      const client = newClientKey();
      expect(client).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(historySearchQuerySchema.safeParse({ q: 'ab', client }).success).toBe(true);
      keys.add(client);
    }
    expect(keys.size).toBe(1000);
  });
});
