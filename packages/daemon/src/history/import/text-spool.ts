/**
 * M2's `Spool` for the archive writer (memory and history M4): where a
 * recovered artifact past the spool threshold goes while one conversation is
 * written. Each text gets its own spool file, sealed when it is finished, so
 * the writer can read one text while it spools the next (an artifact update
 * reads the current version while it writes the new one). Files are named by
 * a random token and a counter in the import's own `spool/` folder, and
 * `removeAll` removes them once the conversation is done.
 */
import { randomBytes } from 'node:crypto';
import type { Spool, SpooledText, SpoolWriter } from '../archive/model.js';
import { SpoolFile } from './spool.js';

export class TextSpool implements Spool {
  private readonly files = new Set<SpoolFile>();
  private readonly token = randomBytes(8).toString('hex');
  private counter = 0;

  constructor(
    private readonly dir: string,
    private readonly written?: (bytes: number) => void,
  ) {}

  create(): SpoolWriter {
    let file: Promise<SpoolFile> | null = null;
    let writer: SpoolWriter | null = null;
    const open = async (): Promise<SpoolWriter> => {
      if (writer) return writer;
      file ??= this.newFile();
      const made = await file;
      writer = made.create();
      return writer;
    };
    return {
      write: async (chunk: string) => {
        await (await open()).write(chunk);
      },
      finish: async (): Promise<SpooledText> => {
        const text = await (await open()).finish();
        await (await file!).seal();
        return text;
      },
    };
  }

  /** Removes every file made so far. Never throws. Resolves to how many could not be removed. */
  async removeAll(): Promise<number> {
    let left = 0;
    for (const file of [...this.files]) if (!(await file.remove())) left++;
    return left;
  }

  private async newFile(): Promise<SpoolFile> {
    this.counter++;
    const file = await SpoolFile.create(
      this.dir,
      `${this.token}-t${this.counter}.spool`,
      () => this.files.delete(file),
      this.written,
    );
    this.files.add(file);
    return file;
  }
}
