// A stand-in Windows runtime owner for pty/console-reap-windows.test.ts, in a
// process of its own, as an owner is (the built PtyManager, with a roots
// record and the test run's ConPTY helper):
//
//   node console-reap-owner.mjs <dir> <puddle-conpty.exe> <gui.exe>
//
// It starts `cmd.exe` in a ConPTY and types into it a GUI programme (`start`),
// a Start-Process child (a console of its own) and, in the foreground, a node
// child that ignores its console's close (CTRL_CLOSE_EVENT is Node's SIGHUP
// on Windows). Each names `<dir>` and its role on its command line. It
// prints `ready` once its record names the console host, then waits to be
// killed: the test ends it with `taskkill /F`, as a crash would.
import { join } from 'node:path';

const dist = (path) => new URL(`../../dist/${path}`, import.meta.url).href;
const { setConptyHelperPathForTests } = await import(dist('pty/conpty-helper-path.js'));
const { PtyManager } = await import(dist('pty/pty-manager.js'));
const { LogStore } = await import(dist('logs/log-store.js'));
const { ptyRootsFile, readPtyRoots } = await import(dist('pty/pty-roots.js'));

const [dir, helper, gui] = process.argv.slice(2);
if (!dir || !helper || !gui) throw new Error('usage: console-reap-owner.mjs <dir> <helper> <gui>');
setConptyHelperPathForTests(helper);
const rootsFile = ptyRootsFile(dir);
const logs = new LogStore(join(dir, 'logs'), 64 * 1024);
const ptys = new PtyManager(logs, undefined, undefined, undefined, undefined, {
  rootsFile,
  requireHelper: true,
});
let output = '';
ptys.on('data', (event) => (output += event.data));
const cmd = join(process.env.SystemRoot, 'System32', 'cmd.exe');
await ptys.spawnPrepared(
  'owner',
  'agent',
  cmd,
  ['/d', '/k'],
  { cwd: dir },
  { cols: 120, rows: 32 },
  () => true,
);
const until = async (check, what) => {
  const deadline = Date.now() + 30_000;
  while (!check()) {
    if (Date.now() > deadline)
      throw new Error(`timed out waiting for ${what}: ${JSON.stringify(output.slice(-500))}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
};
// (ConPTY paints with escapes: the prompt's '>' is all that is looked for.)
await until(() => output.includes('>'), 'a prompt');
const node = process.execPath;
const keep = 'setInterval(()=>{},1e9)';
const powershell = join(
  process.env.SystemRoot,
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);
// (Windows PowerShell's -ArgumentList joins its arguments unquoted: no spaces.)
ptys.write('owner', 'agent', `start "" "${gui}" 120 "${dir}:gui"\r`);
ptys.write(
  'owner',
  'agent',
  `"${powershell}" -NoLogo -NoProfile -NonInteractive -Command "Start-Process -WindowStyle Hidden '${node}' -ArgumentList '-e','${keep}','${dir}:start-process'"\r`,
);
ptys.write(
  'owner',
  'agent',
  `"${node}" -e "process.on('SIGHUP',()=>{});${keep}" "${dir}:ignoring"\r`,
);
await until(
  () => readPtyRoots(rootsFile)?.roots[0]?.host !== undefined,
  'the recorded console host',
);
process.stdout.write('ready\n');
setInterval(() => {}, 1e9);
