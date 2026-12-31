#!/usr/bin/env node
// A manual check of history worker processes inside a puddled that a real
// systemd user manager supervises (docs/acceptance/workspace/memory-and-history.md,
// "History workers under a real systemd"). Outside CI and the gate lists.
//
//   pnpm build && pnpm build:tarball
//   node scripts/acceptance/history-worker-systemd.mjs \
//       --tarball dist-release/puddled-v<version>-linux-<arch>.tar.gz \
//       [--cases inside,stop-idle,stop-busy,frozen,restart,kill] [--runs 3] [--cold 5] \
//       [--conversations 1500] [--report <file.json>] [--keep]
//
// Cases: inside (case 1), stop-idle and stop-busy (case 2), frozen (case 3),
// restart (case 4) and kill (case 5) of the record. It prints one JSON report.
//
// Its limits are built in:
// - It refuses unless this is Linux with a reachable systemd user manager, run
//   as a normal user. It refuses when a unit named puddled is active in the
//   user or the system manager, and when the user manager's environment holds
//   a CLAUDE*, ANTHROPIC* or PUDDLE_AGENT_* variable (a unit inherits it).
// - It installs the archive into a new temporary home with the real installer
//   (--no-supervisor: no unit written, nothing started), then links one
//   test-named unit at runtime level, puddle-stop-test-<random>.service. Its
//   [Service] lines are read from scripts/install.sh, with the temporary home
//   in place of %h and HOME set to it. No KillMode or TimeoutStopSec is added,
//   so systemd's defaults apply.
// - It reaches the daemon only through the CLI's own frontend gateway, as the
//   isolated e2e tests do. Synthetic data only: no agent CLI runs and no
//   account signs in. It signals only processes of its own unit.
// - At the end it stops and unlinks the unit, removes the temporary home and
//   checks that no test unit and no process naming the home is left. A
//   SIGINT, SIGTERM or SIGHUP runs the same cleanup before it exits, and puts
//   the report so far on stderr.
//
// It then judges each case's record against what SPEC describes
// (./history-worker-systemd/verdicts.mjs) and exits 1 when any check fails.
//
// Nothing here reads or changes ~/.puddle, ~/.config or a unit named puddled.
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { caseFrozen, caseKill, caseRestart } from './history-worker-systemd/cases-faults.mjs';
import { caseInside, caseStopBusy, caseStopIdle } from './history-worker-systemd/cases-running.mjs';
import { CLI, closeFrontend, freePort } from './history-worker-systemd/daemon.mjs';
import { buildExport } from './history-worker-systemd/export.mjs';
import {
  checkHost,
  linkUnit,
  makeHome,
  now,
  Refusal,
  round,
  run,
  systemctl,
  UNIT_PREFIX,
  unlinkUnit,
} from './history-worker-systemd/host.mjs';
import { strays } from './history-worker-systemd/processes.mjs';
import { verdict } from './history-worker-systemd/verdicts.mjs';

/** Each case and its record: case 1 fills one object, the others push one entry per run. */
const CASES = {
  inside: { run: caseInside, record: () => ({}) },
  'stop-idle': { run: caseStopIdle, record: () => [] },
  'stop-busy': { run: caseStopBusy, record: () => [] },
  frozen: { run: caseFrozen, record: () => [] },
  restart: { run: caseRestart, record: () => [] },
  kill: { run: caseKill, record: () => [] },
};

const SIGNALS = ['SIGINT', 'SIGTERM', 'SIGHUP'];

function parseArgs(argv) {
  const options = {
    tarball: undefined,
    cases: Object.keys(CASES),
    runs: 3,
    cold: 5,
    conversations: 1500,
    report: undefined,
    keep: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    const value = () => {
      const next = argv[++i];
      if (next === undefined) throw new Refusal(`${flag} needs a value`);
      return next;
    };
    if (flag === '--tarball') options.tarball = path.resolve(value());
    else if (flag === '--cases') options.cases = value().split(',');
    else if (flag === '--runs') options.runs = Number(value());
    else if (flag === '--cold') options.cold = Number(value());
    else if (flag === '--conversations') options.conversations = Number(value());
    else if (flag === '--report') options.report = path.resolve(value());
    else if (flag === '--keep') options.keep = true;
    else throw new Refusal(`unknown flag ${flag}`);
  }
  if (!options.tarball) throw new Refusal('--tarball <puddled-v*-linux-*.tar.gz> is required');
  for (const name of options.cases) {
    if (!(name in CASES)) throw new Refusal(`unknown case ${name}`);
  }
  for (const key of ['runs', 'cold', 'conversations']) {
    if (!Number.isSafeInteger(options[key]) || options[key] < 1) {
      throw new Refusal(`--${key} must be a positive integer`);
    }
  }
  return options;
}

async function cleanup(state, options) {
  await closeFrontend(state).catch(() => undefined);
  return cleanupSync(state, options);
}

/**
 * Every cleanup step that needs no event loop, so a signal handler can run it
 * before it exits: the frontend by its handle, the unit, then the home.
 */
function cleanupSync(state, options) {
  const report = {};
  if (state.frontend && !state.frontend.closeSync()) report.frontendLeft = state.frontend.pid;
  if (state.linked) report.unitLoadState = unlinkUnit(state);
  const units = systemctl('list-units', '--all', '--no-legend', '--plain', `${UNIT_PREFIX}*`);
  report.testUnitsLeft = units.stdout.trim() ? units.stdout.trim().split('\n') : [];
  report.processesLeft = state.home ? strays(state.home) : [];
  if (report.frontendLeft)
    report.processesLeft.push({ pid: report.frontendLeft, cmdline: 'frontend' });
  // A process left behind keeps its home, so it can be looked at; nothing here signals it.
  if (state.home && !options.keep && report.processesLeft.length === 0) {
    rmSync(state.home, { recursive: true, force: true });
  }
  report.homeRemoved = state.home ? !existsSync(state.home) : true;
  return report;
}

async function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
    checkHost({ tarball: options.tarball, cli: CLI });
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    console.error(`refused: ${error.message}`);
    process.exit(2);
  }
  const state = { name: `${UNIT_PREFIX}${Math.random().toString(16).slice(2, 8)}.service` };
  const report = { started: new Date().toISOString(), unit: state.name, cases: {} };
  const onSignal = (signal) => {
    report.interrupted = signal;
    report.cleanup = cleanupSync(state, options);
    const text = JSON.stringify(report, null, 2);
    if (options.report) writeFileSync(options.report, text + '\n');
    process.stderr.write(`interrupted by ${signal}, cleaned up:\n${text}\n`);
    process.exit(128 + os.constants.signals[signal]);
  };
  for (const signal of SIGNALS) process.once(signal, onSignal);
  try {
    Object.assign(state, makeHome(options.tarball));
    report.installer = state.installer;
    writeFileSync(
      path.join(state.puddleHome, 'config.json'),
      JSON.stringify({ configVersion: 3, port: await freePort() }, null, 2) + '\n',
      { mode: 0o600 },
    );
    state.exportFile = path.join(state.home, 'export.zip');
    report.exportBytes = await buildExport(state.exportFile, options.conversations);
    report.exportConversations = options.conversations;
    linkUnit(state);
    report.unitSettings = state.unitSettings;
    const node = path.join(state.puddleHome, 'bin', 'current', 'bin', 'node');
    report.node = run(node, ['--version']).stdout.trim();
    for (const name of options.cases) {
      console.error(`case ${name}...`);
      const started = now();
      // In the report before it runs, so a failure part-way keeps the runs that ended.
      const record = CASES[name].record();
      report.cases[name] = record;
      await CASES[name].run(state, options, record);
      console.error(`case ${name} done in ${round((now() - started) / 1000)} s`);
    }
  } catch (error) {
    report.error = String(error?.stack ?? error);
  } finally {
    report.cleanup = await cleanup(state, options);
  }
  report.verdict = verdict(report.cases, options);
  for (const signal of SIGNALS) process.removeListener(signal, onSignal);
  const text = JSON.stringify(report, null, 2);
  if (options.report) writeFileSync(options.report, text + '\n');
  console.log(text);
  const { testUnitsLeft, processesLeft } = report.cleanup;
  for (const failure of report.verdict.failed) {
    console.error(
      `failed: ${failure.case}${failure.run ? ` run ${failure.run}` : ''}: ${failure.check}`,
    );
  }
  console.error(`${report.verdict.checked} checks, ${report.verdict.failed.length} failed`);
  if (
    report.error ||
    report.verdict.failed.length ||
    testUnitsLeft.length ||
    processesLeft.length
  ) {
    process.exit(1);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
