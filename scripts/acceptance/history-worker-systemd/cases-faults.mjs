// Cases 3 to 5 of the history worker systemd check: a frozen worker, a
// restart and a killed daemon, each in the middle of an import.
import {
  archiveTotal,
  busyImport,
  closeFrontend,
  historyFiles,
  importStateOrError,
  openFrontend,
  searchRoute,
} from './daemon.mjs';
import { ensureUp, journal, now, round, showUnit, systemctl, until, waitReady } from './host.mjs';
import {
  freeze,
  keepFrozen,
  leftovers,
  procInfo,
  stopWatched,
  strays,
  waitNoWorker,
  workers,
  workerSummary,
} from './processes.mjs';

/** A busy import whose worker is then stopped by SIGSTOP. */
async function frozenWorker(state, label) {
  const { main } = await ensureUp(state);
  const frontend = await openFrontend(state);
  let busy;
  try {
    busy = await busyImport(state, frontend, label);
  } finally {
    await closeFrontend(state);
  }
  return { main, busy, frozen: await freeze(busy.worker.pid) };
}

/** A busy import, with the frontend closed again so nothing but the unit acts on the daemon. */
async function busyWorker(state, label) {
  const { main } = await ensureUp(state);
  const frontend = await openFrontend(state);
  try {
    return { main, busy: await busyImport(state, frontend, label) };
  } finally {
    await closeFrontend(state);
  }
}

/** Case 3: a worker frozen by SIGSTOP, standing in for a stuck one. */
export async function caseFrozen(state, options, runs) {
  for (let i = 0; i < options.runs; i++) {
    // (a) systemctl stop with the worker stopped once.
    let { main, busy, frozen } = await frozenWorker(state, `frozen-once-${i + 1}`);
    const once = {
      worker: workerSummary(busy.worker, state, main),
      frozen,
      stop: await stopWatched(state),
      after: leftovers(state),
    };

    // (b) The same stop, with the worker stopped again whenever systemd's SIGCONT resumes it.
    ({ main, busy, frozen } = await frozenWorker(state, `frozen-kept-${i + 1}`));
    const stopping = stopWatched(state);
    const resent = await keepFrozen(busy.worker.pid, stopping);
    const kept = {
      worker: workerSummary(busy.worker, state, main),
      frozen,
      resentSigstop: resent,
      stop: await stopping,
      after: leftovers(state),
    };

    // (c) SIGTERM to the daemon alone, so nothing but puddled's drain deadline can end the worker.
    ({ main, busy, frozen } = await frozenWorker(state, `frozen-main-${i + 1}`));
    const since = Date.now();
    const signalled = now();
    const sent = systemctl('kill', '--kill-whom=main', '--signal=SIGTERM', state.name);
    let workerGoneMs = null;
    let mainGoneMs = null;
    const settled = await until(
      () => {
        if (workerGoneMs === null && !procInfo(busy.worker.pid)) {
          workerGoneMs = round(now() - signalled);
        }
        if (mainGoneMs === null && !procInfo(main)) mainGoneMs = round(now() - signalled);
        return workerGoneMs !== null && mainGoneMs !== null;
      },
      Boolean,
      120_000,
      20,
    );
    const log = journal(state, since).lines;
    const ready = await waitReady(state);
    runs.push({
      stoppedOnce: once,
      keptFrozen: kept,
      daemonOnly: {
        signalExit: sent.status,
        frozen,
        workerGoneMs,
        mainGoneMs,
        settled: settled === true,
        restartedMain: ready.main !== main,
        log,
      },
    });
  }
}

/** Case 4: `systemctl restart` in the middle of an import. */
export async function caseRestart(state, options, runs) {
  for (let i = 0; i < options.runs; i++) {
    const { main, busy } = await busyWorker(state, `restart-${i + 1}`);
    const restart = await stopWatched(state, 'restart');
    const ready = await waitReady(state);
    const frontend = await openFrontend(state);
    let search;
    let interrupted;
    let archiveChats;
    try {
      search = await frontend.timed(searchRoute(busy.profile));
      interrupted = await importStateOrError(frontend, busy.profile, busy.importId);
      archiveChats = await archiveTotal(frontend, busy.profile);
    } finally {
      await closeFrontend(state);
    }
    const live = new Set([ready.main, ...workers(state).map((info) => info.pid)]);
    runs.push({
      worker: workerSummary(busy.worker, state, main),
      restart,
      newMain: ready.main !== main,
      oldMainAlive: procInfo(main) !== null,
      oldWorkersAlive: restart.workersBefore.filter((pid) => procInfo(pid) !== null),
      search,
      interrupted,
      archiveChats,
      files: historyFiles(state, busy.profile),
      otherProcesses: strays(state.home).filter((proc) => !live.has(proc.pid)),
    });
  }
}

/** Case 5: SIGKILL to the daemon's main process in the middle of an import. */
export async function caseKill(state, options, runs) {
  for (let i = 0; i < options.runs; i++) {
    const { main, busy } = await busyWorker(state, `kill-${i + 1}`);
    const restartsBefore = Number(showUnit(state.name, ['NRestarts']).NRestarts);
    const since = Date.now();
    const killed = now();
    process.kill(main, 'SIGKILL');
    const gone = await until(
      () => procInfo(busy.worker.pid),
      (info) => info === null,
      120_000,
      20,
    );
    const workerGoneMs = gone === null ? round(now() - killed) : null;
    const filesBeforeRestart = historyFiles(state, busy.profile);
    const ready = await waitReady(state);
    const readyMs = round(now() - killed);
    const log = journal(state, since).lines;
    const frontend = await openFrontend(state);
    let search;
    let interrupted;
    let archiveChatsAfterList;
    try {
      search = await frontend.timed(searchRoute(busy.profile));
      interrupted = await importStateOrError(frontend, busy.profile, busy.importId);
      // The archive list sweeps staging a crash left (SPEC, history imports).
      archiveChatsAfterList = await archiveTotal(frontend, busy.profile);
    } finally {
      await closeFrontend(state);
    }
    await waitNoWorker(state, 180_000);
    runs.push({
      worker: workerSummary(busy.worker, state, main),
      workerGoneMs,
      filesBeforeRestart,
      readyMs,
      restarts: Number(showUnit(state.name, ['NRestarts']).NRestarts) - restartsBefore,
      newMain: ready.main !== main,
      search,
      interrupted,
      archiveChatsAfterList,
      filesOnceIdle: historyFiles(state, busy.profile),
      log,
    });
  }
}
