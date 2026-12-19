import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const FOLDER = join(import.meta.dirname, '../../../src/features/past-chats/continue');

describe('the continue feature holds no preview hooks (8.2)', () => {
  it('names no preview global or storage key in its sources', () => {
    const files = readdirSync(FOLDER).filter((file) => /\.tsx?$/.test(file));
    expect(files.length).toBeGreaterThan(5);
    for (const file of files) {
      const source = readFileSync(join(FOLDER, file), 'utf8');
      expect(source, file).not.toMatch(/__preview|puddle-preview/);
    }
  });
});
