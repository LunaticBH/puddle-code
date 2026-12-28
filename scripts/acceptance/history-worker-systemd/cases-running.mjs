// Cases 1 and 2 of the history worker systemd check: work inside the running
// daemon, and `systemctl stop` with an idle or a busy worker.
import path from 'node:path';
import {
  archiveTotal,
  busyImport,
  closeFrontend,
  historyFiles,
  importStateOrError,
  newProfile,
  openFrontend,
  pingFor,
  pingStats,
  searchRoute,
  searchStartingWorker,
  upload,
  waitImportEnd,
} from './daemon.mjs';
import { ensureUp, now, round, sleep, startUnit } from './host.mjs';
import {
  leftovers,
  listTree,
  stopWatched,
  waitNoWorker,
  workers,
  workerSummary,
} from './processes.mjs';

/**
 * Case 1: the worker's life inside the running daemon, its latency and the
 * pause probe. `result` is already in the report, so a failure keeps what ran.
 */
export async function caseInside(state, options, result) {
  Object.assign(result, { cold: [], warm: [], gone: [], probes: [], worker: [] });
  const { main } = await ensureUp(state);
  result.workersBeforeFirstRequest = workers(state).length;
  const frontend = await openFrontend(state);
  try {
    const profile = await newProfile(frontend, 'inside');
    result.workersAfterProfile = workers(state).length;
    for (let i = 0; i < options.cold; i++) {
      await waitNoWorker(state);
      const { search, worker } = await searchStartingWorker(state, frontend, profile);
      result.cold.push(search.ms);
      result.worker.push(workerSummary(worker, state, main));
      for (let w = 0; w < 5; w++) {
        const warm = await frontend.timed(searchRoute(profile));
        result.warm.push(warm.ok ? warm.ms : `status ${warm.status}`);
      }
      const last = now();
      await waitNoWorker(state);
      result.gone.push(round(now() - last));
    }
    result.compileCache = listTree(path.join(state.puddleHome, 'cache', 'history-worker'));
    for (let i = 0; i < options.runs; i++) {
      await waitNoWorker(state);
      const baseline = await pingFor(frontend, 2000);
      const pings = pingFor(frontend, 2600);
      await sleep(300);
      const cold = await frontend.timed(searchRoute(profile));
      const during = await pings;
      result.probes.push({
        baseline: pingStats(baseline),
        coldSearchMs: cold.ms,
        duringColdStart: pingStats(during),
      });
    }
  } finally {
    await closeFrontend(state);
  }
}

/** Case 2a: `systemctl stop` while a worker is alive and idle. Each run is pushed to `runs` as it ends. */
export async function caseStopIdle(state, options, runs) {
  for (let i = 0; i < options.runs; i++) {
    const { main } = await ensureUp(state);
    const frontend = await openFrontend(state);
    let worker;
    try {
      const profile = await newProfile(frontend, `idle-${i + 1}`);
      worker = workerSummary(
        (await searchStartingWorker(state, frontend, profile)).worker,
        state,
        main,
      );
    } finally {
      await closeFrontend(state);
    }
    const stop = await stopWatched(state);
    runs.push({ worker, stop, after: leftovers(state) });
  }
}

/** Case 2b: `systemctl stop` in the middle of an import, then a start and what it left. */
export async function caseStopBusy(state, options, runs) {
  for (let i = 0; i < options.runs; i++) {
    const { main } = await ensureUp(state);
    const frontend = await openFrontend(state);
    let busy;
    try {
      busy = await busyImport(state, frontend, `busy-${i + 1}`);
    } finally {
      await closeFrontend(state);
    }
    const stop = await stopWatched(state);
    const stopped = { files: historyFiles(state, busy.profile), leftovers: leftovers(state) };
    const restart = await afterRestart(state, busy, i === options.runs - 1);
    runs.push({
      progressAtStop: busy.progress,
      worker: workerSummary(busy.worker, state, main),
      stop,
      stopped,
      restart,
    });
  }
}

/** Starts the unit again and reads what the interrupted import left. */
async function afterRestart(state, busy, reimport) {
  await startUnit(state);
  const filesAtStart = historyFiles(state, busy.profile);
  const frontend = await openFrontend(state);
  try {
    const listed = await frontend.json('GET', `/api/profiles/${busy.profile.id}/history/imports`);
    const interrupted = await importStateOrError(frontend, busy.profile, busy.importId);
    const archiveChats = await archiveTotal(frontend, busy.profile);
    const searchAfterRestart = await frontend.timed(searchRoute(busy.profile));
    // The index's window and worker end on their own; no journal may be left by then.
    await waitNoWorker(state, 180_000);
    const out = {
      listed,
      interrupted,
      archiveChats,
      searchAfterRestart,
      filesAtStart,
      filesOnceIdle: historyFiles(state, busy.profile),
    };
    if (reimport) {
      // SPEC: a stopped import does not write the chat it was in, so the next import writes it.
      const sent = now();
      const again = await upload(frontend, busy.profile, state.exportFile);
      const { ended, transient } = await waitImportEnd(frontend, busy.profile, again.id);
      out.reimport = {
        state: ended?.state,
        done: ended?.done,
        total: ended?.total,
        transient,
        ms: round(now() - sent),
        archiveChats: await archiveTotal(frontend, busy.profile),
      };
    }
    return out;
  } finally {
    await closeFrontend(state);
  }
}
