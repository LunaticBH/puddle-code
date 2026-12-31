import { open } from 'node:fs/promises';

/** Read only a bounded suffix of an exact conversation, never an account-wide history. */
export async function lastJsonlOutput(
  path: string,
  pick: (record: Record<string, unknown>) => string | null | undefined,
): Promise<string | null> {
  const file = await open(path, 'r').catch(() => null);
  if (!file) return null;
  try {
    const { size } = await file.stat();
    const start = Math.max(0, size - 128 * 1024);
    const buffer = Buffer.alloc(Math.min(size, 128 * 1024));
    const { bytesRead } = await file.read(buffer, 0, buffer.length, start);
    const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
    if (start) lines.shift();
    return lastJsonlValue(lines, pick);
  } finally {
    await file.close();
  }
}

export function lastJsonlValue(
  lines: string[],
  pick: (record: Record<string, unknown>) => string | null | undefined,
): string | null {
  for (let index = lines.length - 1; index >= 0; index--) {
    try {
      const record: unknown = JSON.parse(lines[index]!);
      if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
      const result = pick(record as Record<string, unknown>);
      // null stops the search, such as a newer user message after a reply.
      if (result !== undefined) return result;
    } catch {
      /* The last record may still be flushing. */
    }
  }
  return null;
}

export function transcriptTimestamp(timestamp: unknown): string | undefined {
  if (typeof timestamp !== 'string') return;
  const time = Date.parse(timestamp);
  if (Number.isFinite(time)) return new Date(time).toISOString();
}
