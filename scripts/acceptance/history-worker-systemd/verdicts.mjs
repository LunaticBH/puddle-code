// The verdict of the history worker systemd check: what each case's record
// must show for the behaviour SPEC describes. The script exits 1 when any
// check fails, so a rerun after a regression does not pass in silence.
// See ../history-worker-systemd.mjs.

/** The heap, semi-space and stack limits puddled gives every history worker. */
export const WORKER_LIMITS = [
  '--max-old-space-size=256',
  '--max-semi-space-size=11',
  '--stack-size=3904',
];

/** A worker outlives its last reply by its idle window, at least this long. */
const IDLE_WINDOW_FLOOR_MS = 10_000;

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const empty = (list) => Array.isArray(list) && list.length === 0;
const cancelled = (value) => typeof value === 'object' && value?.state === 'cancelled';

function workerChecks(check, worker) {
  check('worker is a child of the main process', worker?.childOfMain === true, worker);
  check('worker is in the unit cgroup', worker?.inUnitCgroup === true, worker);
  check(
    'worker carries the limit flags',
    WORKER_LIMITS.every((flag) => worker?.flags?.includes(flag)),
    worker?.flags,
  );
}

/** A stop or restart systemd ended cleanly, with no worker started during it. */
function stopChecks(check, stop) {
  check('systemctl exit 0', stop?.exit === 0, stop?.exit);
  check('Result=success', stop?.unit?.Result === 'success', stop?.unit?.Result);
  check('no SIGKILL or timeout from systemd', stop?.finalKill === false, stop?.finalKill);
  check('no new worker during the stop', empty(stop?.newWorkersDuring), stop?.newWorkersDuring);
}

/** Nothing of the unit is left after a stop. */
function goneChecks(check, after) {
  check('unit cgroup gone', after?.cgroupExists === false, after?.cgroupExists);
  check('no process in the cgroup', empty(after?.cgroupPids), after?.cgroupPids);
  check('no process names the home', empty(after?.strays), after?.strays);
}

/** An interrupted import reads cancelled, counting exactly the chats on disk and in the archive. */
function interruptedChecks(check, interrupted, archiveChats, chatsOnDisk) {
  check('interrupted import reads cancelled', cancelled(interrupted), interrupted);
  check('interrupted done equals archive chats', interrupted?.done === archiveChats, {
    done: interrupted?.done,
    archiveChats,
  });
  check('archive chats equal chat files', archiveChats === chatsOnDisk, {
    archiveChats,
    chatsOnDisk,
  });
}

function filesChecks(check, label, files, { index = true, staging = true } = {}) {
  if (index) {
    check(
      `${label}: index holds only index.sqlite`,
      same(files?.index, ['index.sqlite']),
      files?.index,
    );
  }
  if (staging) {
    check(`${label}: no staging left`, (files?.imports ?? []).length === 0, files?.imports);
  }
  check(`${label}: no stray archive file`, empty(files?.oddArchiveFiles), files?.oddArchiveFiles);
}

const RULES = {
  inside(check, record) {
    check(
      'no worker before the first request',
      record.workersBeforeFirstRequest === 0,
      record.workersBeforeFirstRequest,
    );
    check(
      'no worker after a profile is made',
      record.workersAfterProfile === 0,
      record.workersAfterProfile,
    );
    check(
      'every cold search answered',
      record.cold?.length > 0 && record.cold.every(Number.isFinite),
      record.cold,
    );
    check('every warm search answered', record.warm?.every(Number.isFinite), record.warm);
    for (const worker of record.worker ?? []) workerChecks(check, worker);
    check(
      `every worker outlived its last reply by over ${IDLE_WINDOW_FLOOR_MS / 1000} s`,
      record.gone?.length > 0 && record.gone.every((ms) => ms > IDLE_WINDOW_FLOOR_MS),
      record.gone,
    );
  },
  'stop-idle': {
    run(check, run) {
      workerChecks(check, run.worker);
      stopChecks(check, run.stop);
      goneChecks(check, run.after);
    },
  },
  'stop-busy': {
    run(check, run) {
      workerChecks(check, run.worker);
      stopChecks(check, run.stop);
      goneChecks(check, run.stopped?.leftovers);
      filesChecks(check, 'after the stop', run.stopped?.files);
      const restart = run.restart ?? {};
      interruptedChecks(
        check,
        restart.interrupted,
        restart.archiveChats,
        run.stopped?.files?.chats,
      );
      check(
        'search after the start answered',
        restart.searchAfterRestart?.ok === true,
        restart.searchAfterRestart,
      );
      filesChecks(check, 'once idle', restart.filesOnceIdle);
      if (restart.reimport) {
        const again = restart.reimport;
        check('re-import completed', again.state === 'completed', again.state);
        check('re-import done equals its total', again.done === again.total, again);
        check(
          'archive holds every chat after the re-import',
          again.archiveChats === again.total,
          again,
        );
      }
    },
  },
  frozen: {
    run(check, run) {
      for (const [label, part] of [
        ['frozen once', run.stoppedOnce],
        ['kept frozen', run.keptFrozen],
      ]) {
        const scoped = (name, ok, value) => check(`${label}: ${name}`, ok, value);
        workerChecks(scoped, part?.worker);
        stopChecks(scoped, part?.stop);
        goneChecks(scoped, part?.after);
      }
      check(
        'kept frozen: SIGSTOP was sent again',
        run.keptFrozen?.resentSigstop > 0,
        run.keptFrozen?.resentSigstop,
      );
      const only = run.daemonOnly ?? {};
      check('main only: signal sent', only.signalExit === 0, only.signalExit);
      check('main only: worker and main ended', only.settled === true, only);
      check(
        'main only: unit started a new main process',
        only.restartedMain === true,
        only.restartedMain,
      );
    },
  },
  restart: {
    run(check, run) {
      workerChecks(check, run.worker);
      stopChecks(check, run.restart);
      check('new main process', run.newMain === true, run.newMain);
      check('old main process ended', run.oldMainAlive === false, run.oldMainAlive);
      check('old workers ended', empty(run.oldWorkersAlive), run.oldWorkersAlive);
      check('no other process', empty(run.otherProcesses), run.otherProcesses);
      check('search after the restart answered', run.search?.ok === true, run.search);
      interruptedChecks(check, run.interrupted, run.archiveChats, run.files?.chats);
      // The new daemon's index is open for the search, so its WAL files may exist.
      filesChecks(check, 'after the restart', run.files, { index: false });
    },
  },
  kill: {
    run(check, run) {
      workerChecks(check, run.worker);
      check(
        'busy worker ended after the kill',
        Number.isFinite(run.workerGoneMs),
        run.workerGoneMs,
      );
      check('one restart', run.restarts === 1, run.restarts);
      check('new main process', run.newMain === true, run.newMain);
      check('search after the restart answered', run.search?.ok === true, run.search);
      interruptedChecks(
        check,
        run.interrupted,
        run.archiveChatsAfterList,
        run.filesOnceIdle?.chats,
      );
      filesChecks(check, 'once idle', run.filesOnceIdle);
    },
  },
};

/**
 * Checks every case record in `cases` that ran, including runs a failure cut
 * short. Returns how many checks ran and each that failed.
 */
export function verdict(cases, options) {
  const failed = [];
  let checked = 0;
  for (const [name, record] of Object.entries(cases)) {
    const rule = RULES[name];
    const checker = (run) => (label, ok, value) => {
      checked++;
      if (!ok) failed.push({ case: name, ...(run === null ? {} : { run }), check: label, value });
    };
    if (typeof rule === 'function') {
      rule(checker(null), record);
      continue;
    }
    if (!Array.isArray(record)) continue;
    const runs = checker(null);
    runs(`${options.runs} runs recorded`, record.length === options.runs, record.length);
    record.forEach((run, index) => rule.run(checker(index + 1), run));
  }
  return { checked, failed };
}
