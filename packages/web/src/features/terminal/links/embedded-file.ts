import type { PathCandidate } from './file-link-paths';

/** OSC 8 file URLs refer to the PTY host, including when the viewer is connected over SSH. */
export function embeddedFileTarget(
  uri: string,
  hostname?: string,
): Pick<PathCandidate, 'path' | 'line' | 'column'> | null {
  if (!/^file:\//i.test(uri) || /[\\?\p{Cc}]/u.test(uri)) return null;
  try {
    const url = new URL(uri);
    // URL normalises localhost to the empty file authority.
    if (url.hostname && url.hostname !== hostname?.toLowerCase()) return null;
    if (/%2f/i.test(url.pathname)) return null;
    const path = decodeURIComponent(url.pathname);
    if (!path.startsWith('/') || path.startsWith('//') || /\p{Cc}/u.test(path)) return null;
    if (!url.hash) return { path };
    const location = /^#L([1-9]\d{0,8})(?:C([1-9]\d{0,8}))?$/i.exec(url.hash);
    if (!location) return null;
    return {
      path,
      line: Number(location[1]),
      ...(location[2] && { column: Number(location[2]) }),
    };
  } catch {
    return null;
  }
}
