import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';

const formats = new Map([
  ['image/png', 'png_pipe'],
  ['image/jpeg', 'jpeg_pipe'],
  ['image/webp', 'webp_pipe'],
  ['image/gif', 'gif'],
  ['image/bmp', 'bmp_pipe'],
  ['image/avif', 'mov'],
  ['video/mp4', 'mov'],
  ['video/quicktime', 'mov'],
  ['video/webm', 'matroska'],
  ['video/x-matroska', 'matroska'],
  ['video/x-msvideo', 'avi'],
]);
let active = 0;
const limit = 24 * 1024;
export function canPreview(mime: string | null, size: number) {
  return size >= 256 * 1024 && !!mime && (formats.has(mime) || mime === 'application/pdf');
}

// Fixed, noninteracting decoders get a bounded byte stream, never a filename,
// URL, shell command or credentials. Missing tools simply skip the preview.
export async function thumbnail(
  path: string,
  mime: string,
  signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const format = formats.get(mime);
  const pdf = mime === 'application/pdf';
  if (active >= 2 || signal.aborted || (!pdf && !format)) return null;
  active++;
  try {
    const executable = pdf ? 'pdftoppm' : 'ffmpeg';
    const args = pdf
      ? ['-f', '1', '-l', '1', '-singlefile', '-scale-to', '320', '-jpeg', '-']
      : [
          '-nostdin',
          '-v',
          'error',
          '-threads',
          '1',
          '-max_alloc',
          '67108864',
          '-max_pixels',
          '32000000',
          '-protocol_whitelist',
          'pipe',
          '-f',
          format!,
          '-i',
          'pipe:0',
          '-frames:v',
          '1',
          '-an',
          '-sn',
          '-vf',
          'scale=320:320:force_original_aspect_ratio=decrease',
          '-threads',
          '1',
          '-q:v',
          '7',
          '-f',
          'mjpeg',
          'pipe:1',
        ];
    return await new Promise((resolve) => {
      const child = spawn(executable, args, {
        stdio: ['pipe', 'pipe', 'ignore'],
        // Windows programmes need SystemRoot to start. No console window opens for them.
        env: {
          PATH: process.env.PATH,
          ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
        },
        windowsHide: true,
        timeout: 2500,
        killSignal: 'SIGKILL',
      });
      const source = createReadStream(path, { end: 32 * 1024 * 1024 - 1 });
      const cancel = () => {
        child.kill('SIGKILL');
        source.destroy();
      };
      const output: Buffer[] = [];
      let bytes = 0;
      signal.addEventListener('abort', cancel, { once: true });
      source.on('error', cancel);
      child.stdin.on('error', () => source.destroy());
      child.on('error', () => source.destroy());
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > limit) cancel();
        else output.push(chunk);
      });
      child.once('close', (code) => {
        source.destroy();
        signal.removeEventListener('abort', cancel);
        const data = Buffer.concat(output);
        resolve(
          !signal.aborted && code === 0 && bytes <= limit && data[0] === 255 && data[1] === 216
            ? Uint8Array.from(data)
            : null,
        );
      });
      source.pipe(child.stdin);
    });
  } catch {
    return null;
  } finally {
    active--;
  }
}
