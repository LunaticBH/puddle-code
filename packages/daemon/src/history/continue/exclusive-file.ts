/**
 * Files the continue builder creates (memory and history M15a, brief
 * section 6). Each is created exclusively (`'wx'`, mode 0600), so nothing
 * that stood at its path is ever changed, and synced before it is closed.
 * A failed build leaves what it wrote: M16c removes the whole folder. So
 * `abandon` only closes, and the builder closes every handle before it
 * settles, which keeps Windows from refusing that removal.
 *
 * Directories are flushed the same way before `history/source.json` is
 * written. POSIX opens a folder with `'r'` and calls `fsync`. Windows
 * refuses `'r'` on a folder with `EPERM`, while `'r+'` opens it and `sync`
 * succeeds (measured on Windows 11 with Node 24). Some file systems refuse a
 * folder flush with `EINVAL`, `EPERM`, `EACCES` or `EISDIR`: that is skipped,
 * since nothing more can be done there. Any other error is thrown.
 */
import type { FileHandle } from 'node:fs/promises';
import type { ArchiveFs } from '../files.js';
import { errorCode } from '../files.js';

/** Bytes gathered before one write call. */
const WRITE_BYTES = 64 * 1024;

export class ExclusiveFile {
  private buffer = new Uint8Array(WRITE_BYTES);
  private length = 0;
  private closed = false;
  private count = 0;

  private constructor(
    private readonly handle: FileHandle,
    private readonly counted: (bytes: number) => void,
  ) {}

  /** Creates `path`. `counted` hears every byte the handle reports written. */
  static async open(
    fs: Pick<ArchiveFs, 'open'>,
    path: string,
    counted: (bytes: number) => void = () => {},
  ): Promise<ExclusiveFile> {
    return new ExclusiveFile(await fs.open(path, 'wx', 0o600), counted);
  }

  /** Bytes the handle reported written so far. */
  get written(): number {
    return this.count;
  }

  async write(bytes: Uint8Array): Promise<void> {
    if (this.length + bytes.length > this.buffer.length) await this.flush();
    if (bytes.length >= this.buffer.length) {
      await this.writeAll(bytes);
      return;
    }
    this.buffer.set(bytes, this.length);
    this.length += bytes.length;
  }

  /** Writes what is buffered, syncs and closes. */
  async close(): Promise<void> {
    if (this.closed) return;
    try {
      await this.flush();
      await this.handle.sync();
    } catch (error) {
      await this.abandon();
      throw error;
    }
    this.closed = true;
    await this.handle.close();
  }

  /** Closes without writing what is buffered and without removing the file. */
  async abandon(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.handle.close().catch(() => {});
  }

  private async flush(): Promise<void> {
    if (this.length === 0) return;
    const bytes = this.buffer.subarray(0, this.length);
    this.length = 0;
    await this.writeAll(bytes);
    // The buffer may be reused only once its bytes are written.
  }

  private async writeAll(bytes: Uint8Array): Promise<void> {
    let written = 0;
    while (written < bytes.length) {
      const { bytesWritten } = await this.handle.write(bytes, written, bytes.length - written);
      written += bytesWritten;
      this.count += bytesWritten;
      this.counted(bytesWritten);
    }
  }
}

/** Codes a file system gives when it does not flush folders. */
const NO_FOLDER_FLUSH = new Set(['EINVAL', 'EPERM', 'EACCES', 'EISDIR']);

/** Flushes folder `path` to disk, as said above. */
export async function syncFolder(
  fs: Pick<ArchiveFs, 'open'>,
  path: string,
  platform: NodeJS.Platform,
): Promise<void> {
  let handle: FileHandle;
  try {
    handle = await fs.open(path, platform === 'win32' ? 'r+' : 'r');
  } catch (error) {
    if (NO_FOLDER_FLUSH.has(errorCode(error))) return;
    throw error;
  }
  try {
    await handle.sync();
  } catch (error) {
    if (!NO_FOLDER_FLUSH.has(errorCode(error))) throw error;
  } finally {
    await handle.close().catch(() => {});
  }
}
