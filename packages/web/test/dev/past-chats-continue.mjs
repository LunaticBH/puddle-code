/* global window, document, sessionStorage, performance, requestAnimationFrame, Event */
import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { closeReleaseNotes } from './release-notes.mjs';
import { screenshotPath } from './screenshot-path.mjs';

// Continue this chat in the UI preview (memory and history M17a), against the synthetic
// fixture of src/dev/preview/history-continue.ts. The fake operation moves only when a
// hook is called. The views and their screenshots run in light and dark, at 1440x900 and
// 390x844. The behavioural cases, each of which counts requests, run once at 1440x900 in
// light, so the script stays inside its time budget. CONTINUE_CASES (comma-separated)
// runs only the named cases.
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const only = process.env.CONTINUE_CASES?.split(',').filter(Boolean) ?? null;
const wanted = (name) => only === null || only.includes(name);

const CHAT = '00000000-0000-4000-8000-000000000008';
const HISTORY = '/api/profiles/0000000001/history';
const PREFLIGHT = `${HISTORY}/archive/${CHAT}/continue/preflight`;
const START = `${HISTORY}/archive/${CHAT}/continue`;
const LIST = `${HISTORY}/continues`;
const SESSION_PATH = '/project/0000000002/session/00000000-0000-4000-8000-0000000000c1';
const SCENARIO = 'puddle-preview-continue';
const WIDE = { width: 1440, height: 900 };
const NARROW = { width: 390, height: 844 };
/** The dialog shows within this many ms of the click (F40). */
const MOUNT_BUDGET = 100;

const STEPS = {
  checking: "Preparing the project's folder",
  building: "Building the chat's files",
  registering: 'Registering the project',
  recording: 'Recording the continue in the archive',
  starting: 'Starting the chat',
  removing: 'Removing what this continue made',
};

/** Every key of HISTORY_CONTINUE_REFUSALS as built (34). */
const REFUSALS = [
  'profile_scope',
  'not_found',
  'invalid_id',
  'invalid_chat',
  'invalid_query',
  'invalid_request',
  'request_too_large',
  'invalid_continue',
  'foreign_account',
  'unknown_agent_type',
  'continue_unsupported',
  'history_continue_running',
  'history_import_running',
  'history_continue_committed',
  'history_continue_unrecorded',
  'continue_too_many_artifacts',
  'project_exists',
  'repo_exists',
  'chat_folder_exists',
  'invalid_parent',
  'chat_folder_forbidden',
  'chat_folder_too_long',
  'storage_full',
  'storage_unavailable',
  'continue_room_unknown',
  'history_archive_changed',
  'history_path_unsafe',
  'history_unavailable',
  'host_maintenance',
  'account_env_unsupported',
  'agent_runtime_unsupported',
  'agent_not_installed',
  'account_logged_out',
  'agent_launch_failed',
];
const GENERIC = 'The host could not answer this request.';

const browser = await chromium.launch({ headless: true });
const failures = [];

async function open({ viewport = WIDE, scheme = 'light', scenario = null } = {}) {
  const context = await browser.newContext({ viewport, colorScheme: scheme });
  await context.addInitScript(
    ([key, value]) => {
      if (value !== null) sessionStorage.setItem(key, value);
    },
    [SCENARIO, scenario],
  );
  await context.addInitScript((value) => {
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.dataset.theme = value;
    });
  }, scheme);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(new URL(`archive/${CHAT}`, base).href);
  await closeReleaseNotes(page);
  await page.evaluate((value) => (document.documentElement.dataset.theme = value), scheme);
  await page.locator(`[data-archive-chat="${CHAT}"] h1`).waitFor();
  return { context, page, errors };
}

const action = (page) => page.locator('[data-continue-action]');
const dialog = (page) => page.locator('[data-continue-dialog]');
const submit = (page) => page.locator('[data-continue-submit]');
const log = (page) => page.evaluate(() => [...(window.__previewRequestLog ?? [])]);
const count = async (page, line) => (await log(page)).filter((row) => row === line).length;
const requests = (page) => page.evaluate(() => window.__previewRequests ?? 0);
const hook = (page, name, args = []) =>
  page.evaluate(([fn, values]) => window[fn](...values), [name, args]);
const step = (page) => hook(page, '__previewContinueStep');
async function shot(page, name) {
  // Taken once the dialog's motion has ended, so a picture never catches a fade.
  if ((await dialog(page).count()) > 0) await settle(page);
  await page.screenshot({ path: screenshotPath(`${name}.png`) });
}

async function openDialog(page, answered = true) {
  await action(page).click();
  await dialog(page).waitFor();
  if (answered) await page.locator('[data-continue-lines="answered"]').waitFor();
}

async function enabled(page) {
  await page.waitForFunction(() => {
    const button = document.querySelector('[data-continue-submit]');
    return button instanceof window.HTMLButtonElement && !button.disabled;
  });
}

async function startRun(page) {
  await openDialog(page);
  await enabled(page);
  await submit(page).click();
  await page.locator('[data-continue-running="checking"]').waitFor();
}

/** Waits for the dialog's running animations to finish. */
const settle = (page) =>
  dialog(page).evaluate((node) =>
    Promise.all(node.getAnimations({ subtree: true }).map((animation) => animation.finished)),
  );

const hold = (page, routes) =>
  page.evaluate((paths) => {
    window.__releases ??= {};
    window.__previewHold ??= {};
    for (const path of paths) {
      window.__previewHold[path] = new Promise((resolve) => (window.__releases[path] = resolve));
    }
  }, routes);
const release = (page, routes) =>
  page.evaluate((paths) => {
    for (const path of paths) {
      delete window.__previewHold[path];
      window.__releases[path]();
    }
  }, routes);

async function run(name, body) {
  if (!wanted(name)) return;
  const started = Date.now();
  try {
    await body();
    console.log(`ok ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    failures.push(name);
    console.log(`FAILED ${name}: ${error.message}`);
  }
}

async function finish({ context, errors }) {
  await context.close();
  assert.deepEqual(errors, [], `page errors: ${errors.join(' | ')}`);
}

// 1, 2 and the screenshots: the dialog opens at once, in every theme and width.
for (const viewport of [WIDE, NARROW]) {
  for (const scheme of ['light', 'dark']) {
    const tag = `${scheme}-${viewport.width}`;
    await run(`open-${tag}`, async () => {
      const opened = await open({ viewport, scheme });
      const { page } = opened;
      await page.waitForTimeout(200);
      const before = await log(page);
      assert.ok(!before.some((row) => row.includes('/continue')), 'a continue path was asked');
      await hold(page, [PREFLIGHT, LIST]);
      const mount = await page.evaluate(async () => {
        const start = performance.now();
        document.querySelector('[data-continue-action]').click();
        while (!document.querySelector('[data-continue-dialog] h2'))
          await new Promise((resolve) => requestAnimationFrame(resolve));
        return performance.now() - start;
      });
      console.log(`  ${tag} dialog shown in ${Math.round(mount)} ms`);
      assert.ok(mount <= MOUNT_BUDGET, `the dialog took ${Math.round(mount)} ms`);
      const title = (await page.locator(`[data-archive-chat="${CHAT}"] h1`).textContent()).trim();
      const name = page.locator('[data-continue-name]');
      assert.equal(await name.inputValue(), title);
      assert.match(await page.locator('[data-continue-folder]').textContent(), /^A new folder in /);
      const account = page.locator('[data-continue-account]');
      assert.equal((await account.textContent()).trim(), 'work');
      assert.equal(await page.locator('[data-continue-lines="pending"]').count(), 1);
      assert.ok(await submit(page).isDisabled());
      // Measured once the opening motion has ended, as it scales the dialog.
      await settle(page);
      const boxes = [await name.boundingBox(), await account.boundingBox()];
      await shot(page, `continue-form-loading-${tag}`);
      await release(page, [PREFLIGHT, LIST]);
      await page.locator('[data-continue-lines="answered"]').waitFor();
      await enabled(page);
      assert.deepEqual([await name.boundingBox(), await account.boundingBox()], boxes);
      await page.locator('[data-continue-line="continued"] a').waitFor();
      await shot(page, `continue-form-answered-${tag}`);
      await finish(opened);
    });

    await run(`asks-${tag}`, async () => {
      const opened = await open({ viewport, scheme, scenario: 'asks' });
      await openDialog(opened.page);
      await opened.page.getByText('Claude may ask in the terminal').waitFor();
      await shot(opened.page, `continue-asks-${tag}`);
      await finish(opened);
    });

    // One run through the views for the screenshots: refusal, running, waiting, done, restart.
    await run(`views-${tag}`, async () => {
      const opened = await open({ viewport, scheme });
      const { page } = opened;
      await page.evaluate((key) => sessionStorage.setItem(key, 'refuse-project_exists'), SCENARIO);
      await openDialog(page);
      await enabled(page);
      await submit(page).click();
      await page.locator('[data-continue-refusal="project_exists"]').waitFor();
      await shot(page, `continue-refusal-${tag}`);
      await page.evaluate((key) => sessionStorage.removeItem(key), SCENARIO);
      await submit(page).click();
      await page.locator('[data-continue-running="checking"]').waitFor();
      await step(page);
      await page.locator('[data-continue-waiting]').waitFor();
      await shot(page, `continue-waiting-${tag}`);
      await hook(page, '__previewContinueProgress', [3_000_000, 12_000_000, 4]);
      await page.locator('[data-continue-figure]').waitFor();
      await shot(page, `continue-running-${tag}`);
      for (let n = 0; n < 3; n += 1) await step(page);
      await page.locator('[data-continue-running="starting"]').waitFor();
      // Closed and reopened, the body has no sent id, so done does not open the chat.
      await page.keyboard.press('Escape');
      await dialog(page).waitFor({ state: 'detached' });
      await openDialog(page, false);
      await page.locator('[data-continue-running="starting"]').waitFor();
      await step(page);
      await page.locator('[data-continue-outcome="ended"]').waitFor();
      await shot(page, `continue-done-${tag}`);
      await page.locator('[data-continue-act="again"]').click();
      await page.locator('[data-continue-lines="answered"]').waitFor();
      await enabled(page);
      await submit(page).click();
      await page.locator('[data-continue-running="checking"]').waitFor();
      await hook(page, '__previewContinueRestart');
      await page.locator('[data-continue-outcome="restart"]').waitFor();
      await shot(page, `continue-restart-${tag}`);
      await finish(opened);
    });
  }
}

// 3. No import account: nothing is chosen and Continue waits for a choice.
await run('no-import-account', async () => {
  const opened = await open({ scenario: 'no-import-account' });
  const { page } = opened;
  await openDialog(page, false);
  await page.getByText('Choose an account to see what this continue needs.').waitFor();
  assert.equal(
    (await page.locator('[data-continue-account]').textContent()).trim(),
    'Choose an account',
  );
  assert.ok(await submit(page).isDisabled());
  assert.equal(await count(page, `GET ${PREFLIGHT}`), 0);
  await finish(opened);
});

// 4. Each preflight scenario shows its line.
const LINES = [
  [
    '',
    [
      'About 12 parts to read, roughly 48,000 tokens.',
      'This account trusts the chat projects folder.',
      'Puddle writes rules meant to let Claude edit',
      'Recorded as continued:',
      'Artifacts: 2 to pull from the Claude app, 3 already recovered.',
    ],
    true,
  ],
  ['floor', ['This chat is very large: at least 12 parts'], true],
  ['no-artifacts', ['This chat has no artifacts or links.'], true],
  [
    'trust-unknown',
    ['Puddle could not check whether this account trusts the chat projects folder.'],
    true,
  ],
  [
    'unknowns',
    [
      "Artifacts: The archive's records took too long to read.",
      'Cost: The check was stopped before it ended.',
      'Free space: Puddle could not check the free space.',
      'Puddle could not check whether this account trusts the chat projects folder.',
    ],
    true,
  ],
  [
    'room-full',
    ['Puddle could not confirm enough free space: this needs about', 'is free.'],
    false,
  ],
  ['room-full-null', ['Puddle could not confirm enough free space: this needs about'], false],
  ['mismatch', ['This chat was imported on personal.'], true],
  ['import-running', ['An import is running on this profile. Wait for it to end.'], false],
  ['logged-out', ['work is logged out. Log in from Settings, then check again.'], false],
  ['unanswered', ["work's login check did not answer. Check again in a moment."], false],
];
for (const [scenario, texts, can] of LINES) {
  await run(`lines-${scenario || 'unset'}`, async () => {
    const opened = await open({ scenario: scenario || null });
    const { page } = opened;
    await openDialog(page);
    const lines = (await page.locator('[data-continue-lines]').textContent()) ?? '';
    for (const text of texts) assert.ok(lines.includes(text), `missing: ${text}`);
    if (scenario === 'room-full-null') assert.ok(!lines.includes('is free'));
    if (can) await enabled(page);
    else assert.ok(await submit(page).isDisabled(), 'Continue was enabled');
    await finish(opened);
  });
}

// 4 (E5). Another chat's continue: its line, then one more preflight when it ends.
await run('other-running', async () => {
  const opened = await open({ scenario: 'other-running' });
  const { page } = opened;
  await openDialog(page);
  await page.getByText('Another chat of this profile is being continued as Other chat.').waitFor();
  assert.equal(await page.getByText('A continue of this profile is running.').count(), 0);
  assert.ok(await submit(page).isDisabled());
  const before = await count(page, `GET ${PREFLIGHT}`);
  await step(page);
  await page.locator('[data-continue-other]').waitFor({ state: 'detached' });
  await enabled(page);
  await page.waitForTimeout(300);
  assert.equal(await count(page, `GET ${PREFLIGHT}`), before + 1);
  assert.equal(await page.getByText('A continue of this profile is running.').count(), 0);
  await finish(opened);
});

// 5. A refused or unreadable preflight, and Check again reads once more.
for (const [scenario, text] of [
  ['preflight-error', 'The history is unavailable on this host.'],
  ['preflight-bad', "Puddle could not read the host's answer."],
]) {
  await run(scenario, async () => {
    const opened = await open({ scenario });
    const { page } = opened;
    await openDialog(page, false);
    await page.locator('[data-continue-lines="failed"] [role="alert"]').getByText(text).waitFor();
    const before = await count(page, `GET ${PREFLIGHT}`);
    await page.locator('[data-continue-check-again]').click();
    await page.locator('[data-continue-lines="failed"]').waitFor();
    await page.waitForTimeout(300);
    assert.equal(await count(page, `GET ${PREFLIGHT}`), before + 1);
    assert.ok(await submit(page).isDisabled());
    await finish(opened);
  });
}

// 6 and 10 (E1). Start, each step reads the state once, progress reads nothing, done opens the chat.
await run('start-and-done', async () => {
  const opened = await open();
  const { page } = opened;
  await startRun(page);
  assert.equal(await count(page, `POST ${START}`), 1);
  for (const next of ['building', 'registering', 'recording', 'starting']) {
    const reads = await count(page, `GET ${LIST}`);
    await step(page);
    await page.locator(`[data-continue-running="${next}"]`).getByText(STEPS[next]).waitFor();
    await page.waitForTimeout(150);
    assert.equal(await count(page, `GET ${LIST}`), reads + 1, `reads after ${next}`);
    if (next === 'building') {
      const total = await requests(page);
      await hook(page, '__previewContinueProgress', [1_000_000, 8_000_000, 1]);
      await hook(page, '__previewContinueProgress', [2_000_000, 8_000_000, 2]);
      await page.getByText(/^Read .+ of .+, 2 parts so far$/).waitFor();
      assert.equal(await requests(page), total, 'a progress event made a request');
    }
  }
  assert.equal(await page.locator('[data-continue-cancel]').count(), 0);
  await step(page);
  await page.waitForURL((url) => url.pathname === SESSION_PATH);
  await dialog(page).waitFor({ state: 'detached' });
  // E3: back on the chat, the outcome shows, Continue again, then a run closed and reopened.
  await page.goBack();
  await page.locator(`[data-archive-chat="${CHAT}"] h1`).waitFor();
  await openDialog(page, false);
  await page.locator('[data-continue-outcome="ended"]').waitFor();
  await page.locator('[data-continue-act="again"]').click();
  await page.locator('[data-continue-lines="answered"]').waitFor();
  await enabled(page);
  await submit(page).click();
  await page.locator('[data-continue-running="checking"]').waitFor();
  await page.keyboard.press('Escape');
  await dialog(page).waitFor({ state: 'detached' });
  await openDialog(page, false);
  for (let n = 0; n < 5; n += 1) await step(page);
  await page.locator('[data-continue-outcome="ended"]').waitFor();
  await page.waitForTimeout(200);
  assert.equal(new URL(page.url()).pathname, `/archive/${CHAT}`);
  await page.locator('[data-continue-act="open"]').getByText('Open the chat').click();
  await page.waitForURL((url) => url.pathname === SESSION_PATH);
  await dialog(page).waitFor({ state: 'detached' });
  await finish(opened);
});

// 7. Waiting for other history work.
await run('waiting', async () => {
  const opened = await open({ scenario: 'waiting' });
  await startRun(opened.page);
  await step(opened.page);
  await opened.page.getByText('The build may be waiting for other history work').waitFor();
  await finish(opened);
});

// 8. Cancel before the commit point, and too late after it.
await run('cancel', async () => {
  const opened = await open();
  const { page } = opened;
  await startRun(page);
  await page.locator('[data-continue-cancel]').click();
  await page.getByRole('button', { name: 'Cancelling' }).waitFor();
  const deletes = (await log(page)).filter((row) => row.startsWith(`DELETE ${LIST}/`));
  assert.equal(deletes.length, 1);
  await step(page);
  await page.locator('[data-continue-running="removing"]').waitFor();
  await step(page);
  await page.getByText('The continue was cancelled before the project was registered.').waitFor();
  assert.equal((await log(page)).filter((row) => row.startsWith(`DELETE ${LIST}/`)).length, 1);
  await finish(opened);
});
await run('cancel-late', async () => {
  const opened = await open({ scenario: 'cancel-late' });
  const { page } = opened;
  await startRun(page);
  await page.locator('[data-continue-cancel]').click();
  await page.locator('[data-continue-too-late]').waitFor();
  assert.equal(await page.locator('[data-continue-cancel]').count(), 0);
  await finish(opened);
});

// 9. Every refusal of the built list in its own words, and a folder an earlier continue left.
await run('refusals', async () => {
  const opened = await open();
  const { page } = opened;
  await openDialog(page);
  const seen = new Map();
  for (const code of [...REFUSALS, 'leftover']) {
    await page.evaluate(
      ([key, value]) => sessionStorage.setItem(key, value),
      [SCENARIO, code === 'leftover' ? 'leftover' : `refuse-${code}`],
    );
    await enabled(page);
    await submit(page).click();
    const shown = code === 'leftover' ? 'chat_folder_exists' : code;
    const line = page.locator(`[data-continue-refusal="${shown}"]`);
    await line.waitFor();
    const text = (await line.textContent()).trim();
    assert.ok(text.length > 0 && text !== GENERIC, `${code} has no sentence`);
    seen.set(code, text);
    if (code === 'leftover')
      assert.match(text, /^An earlier continue stopped part-way and left a folder for /);
    if (code === 'chat_folder_exists') assert.ok(!text.includes('left a folder'));
  }
  assert.equal(seen.get('project_exists'), 'A project with this name exists. Choose another name.');
  assert.equal(await count(page, `POST ${START}`), REFUSALS.length + 1);
  await finish(opened);
});

// 10. A chat that did not start opens nothing by itself.
for (const scenario of ['not-started', 'not-started-no-session']) {
  await run(scenario, async () => {
    const opened = await open({ scenario });
    const { page } = opened;
    await startRun(page);
    for (let n = 0; n < 5; n += 1) await step(page);
    await page.getByText('The chat did not start.').waitFor();
    await page.locator('[data-continue-act="open"]').getByText('Open the project').waitFor();
    const named = await page.getByText('Resume it there when you are ready.').count();
    assert.equal(named, scenario === 'not-started' ? 1 : 0);
    await page.waitForTimeout(200);
    assert.equal(new URL(page.url()).pathname, `/archive/${CHAT}`);
    await finish(opened);
  });
}

// 11. A failed continue that left its folder.
await run('failed', async () => {
  const opened = await open({ scenario: 'failed' });
  const { page } = opened;
  await startRun(page);
  for (let n = 0; n < 3; n += 1) await step(page);
  await page.getByText('The continue stopped.').waitFor();
  await page.getByText('Something went wrong while the chat was built.').waitFor();
  await page.getByText(/^It left a folder for /).waitFor();
  await finish(opened);
});

// 12. A reload during a run finds it running.
await run('reload', async () => {
  const opened = await open();
  const { page } = opened;
  await startRun(page);
  await step(page);
  await page.reload();
  await page.locator(`[data-archive-chat="${CHAT}"] h1`).waitFor();
  await openDialog(page, false);
  await page.locator('[data-continue-running="building"]').waitFor();
  await finish(opened);
});

// 13. Puddle restarted: no "failed", and Continue again sends nothing.
await run('restart', async () => {
  const opened = await open();
  const { page } = opened;
  await startRun(page);
  await hook(page, '__previewContinueRestart');
  const outcome = page.locator('[data-continue-outcome="restart"]');
  await outcome.waitFor();
  assert.ok(!(await outcome.textContent()).includes('failed'));
  const posts = await count(page, `POST ${START}`);
  await page.locator('[data-continue-act="again"]').click();
  await page.locator('[data-continue-form="Q8"]').waitFor();
  assert.equal(await count(page, `POST ${START}`), posts);
  await finish(opened);
});

// 14. A start whose reply was lost: found running, and done opens nothing by itself.
await run('lost-start', async () => {
  const opened = await open({ scenario: 'lost-start' });
  const { page } = opened;
  await openDialog(page);
  await enabled(page);
  await submit(page).click();
  await page.locator('[data-continue-running="checking"]').waitFor();
  assert.equal(await count(page, `POST ${START}`), 1);
  for (let n = 0; n < 5; n += 1) await step(page);
  await page.locator('[data-continue-act="open"]').getByText('Open the chat').waitFor();
  await page.waitForTimeout(200);
  assert.equal(new URL(page.url()).pathname, `/archive/${CHAT}`);
  await finish(opened);
});
await run('lost-start-refused', async () => {
  const opened = await open({ scenario: 'lost-start-refused' });
  const { page } = opened;
  await openDialog(page, false);
  await page.locator('[data-continue-outcome="ended"]').waitFor();
  await page.locator('[data-continue-act="again"]').click();
  await page.locator('[data-continue-lines="answered"]').waitFor();
  await enabled(page);
  await submit(page).click();
  await page.locator('[data-continue-outcome="unsure"]').waitFor();
  assert.equal(await count(page, `POST ${START}`), 1);
  assert.equal(new URL(page.url()).pathname, `/archive/${CHAT}`);
  const reads = await count(page, `GET ${LIST}`);
  await page.locator('[data-continue-act="check"]').click();
  await page.waitForTimeout(300);
  assert.equal(await count(page, `GET ${LIST}`), reads + 1);
  await page.locator('[data-continue-outcome="unsure"]').waitFor();
  await finish(opened);
});

// 15. Nothing while closed, and nothing on a return to the window.
await run('quiet', async () => {
  const opened = await open();
  const { page } = opened;
  await startRun(page);
  await page.keyboard.press('Escape');
  await dialog(page).waitFor({ state: 'detached' });
  const total = await requests(page);
  await step(page);
  await step(page);
  await page.waitForTimeout(300);
  assert.equal(await requests(page), total, 'a closed dialog made a request');
  await openDialog(page, false);
  await page.locator('[data-continue-running]').waitFor();
  await page.waitForTimeout(300);
  const from = (await log(page)).length;
  await page.evaluate(() => {
    for (const state of ['hidden', 'visible']) {
      Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }
  });
  await page.waitForTimeout(500);
  const gained = (await log(page)).slice(from);
  const ours = gained.filter(
    (row) =>
      row.includes('/continue') || row.endsWith('/api/accounts') || row.endsWith('/api/agents'),
  );
  assert.deepEqual(ours, [], `read on return: ${ours.join(', ')}`);
  console.log(`  on return the shell read: ${gained.join(', ') || 'nothing'}`);
  await finish(opened);
});

// 16. An older host shows no action.
await run('old-host', async () => {
  const opened = await open({ scenario: 'old-host' });
  await opened.page.waitForTimeout(500);
  assert.equal(await action(opened.page).count(), 0);
  assert.ok(!(await log(opened.page)).some((row) => row.includes('/continue')));
  await finish(opened);
});

// 17. Keyboard: Enter opens, focus is in the name, Escape returns focus to the action.
await run('keyboard', async () => {
  const opened = await open();
  const { page } = opened;
  await action(page).focus();
  await page.keyboard.press('Enter');
  await dialog(page).waitFor();
  await page.waitForTimeout(300);
  const focused = () =>
    page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120) ?? 'nothing');
  assert.equal(
    await page.evaluate(() => document.activeElement?.id),
    'continue-name',
    `open: ${await focused()}`,
  );
  const caret = await page.evaluate(() => {
    const field = document.activeElement;
    return field.selectionStart === field.value.length;
  });
  assert.ok(caret, 'the caret is not at the end');
  await page.keyboard.press('Escape');
  await dialog(page).waitFor({ state: 'detached' });
  await page.waitForTimeout(300);
  assert.ok(
    await page.evaluate(() => document.activeElement?.hasAttribute('data-continue-action')),
    `closed: ${await focused()}`,
  );
  await finish(opened);
});

await browser.close();
if (failures.length > 0) {
  console.log(`past-chats-continue: ${failures.length} failed: ${failures.join(', ')}`);
  process.exit(1);
}
console.log('past-chats-continue: all cases passed');
