import { readFileSync } from 'node:fs';

declare const __PUDDLE_BUILD_VERSION__: string | undefined;

/** Presentation only. Release identity and compatibility must use their original versions. */
export function displayBuildVersion(fallback: string, file?: URL | string): string {
  if (typeof __PUDDLE_BUILD_VERSION__ !== 'undefined') return __PUDDLE_BUILD_VERSION__;
  return readBuildVersion(file) ?? fallback;
}

/** Read passive display metadata without executing installed components. */
export function readBuildVersion(file?: URL | string): string | undefined {
  if (!file) return undefined;
  try {
    const value = readFileSync(file, 'utf8').trim();
    if (isBuildVersion(value)) return value;
  } catch {
    // Older builds do not have display metadata.
  }
  return undefined;
}

export function isBuildVersion(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 128 &&
    /^\d+\.\d+\.\d+(?:\+[a-f0-9]+(?:\.dirty)?)?$/.test(value)
  );
}
