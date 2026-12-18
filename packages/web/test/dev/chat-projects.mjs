/* global window, document, getComputedStyle, HTMLInputElement, Event */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

// A chat project's home and its dialogues (chat-mode C32) against fixture routes: the chats are
// listed newest first by activity without archived ones, the search filters the title and the
// agent title, rename and archive go through the existing session routes, a row opens its chat,
// New chat sends a session that shares the folder (no branch, base branch or directory), and
// "New chat project" shows the real default folder and sends no parent unless it was edited.
// It also searches past chats from the home (memory and history M11b): title rows in the
// keystroke's render, "In messages" below them, keys and the project cut line.
// Synthetic data only. Set SCREENSHOT_DIR to keep pictures in light and dark at desktop and phone
// widths.
const browser = await chromium.launch({ headless: true });
const base = process.env.PREVIEW_URL ?? 'http://localhost:5174/';
const fixture = (query = '') => new URL(`/test/dev/chat-projects-fixture.html${query}`, base).href;
const PROJECT = '00000000c2';
const id = (n) => `00000000-0000-4000-8000-0000000002${n}0`;

async function open(options, query = '') {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(fixture(query));
  await page.locator(`[data-chat-project-home="${PROJECT}"]`).waitFor();
  await page.locator('[data-chat-project-row]').first().waitFor();
  const call = (name, ...args) =>
    page.evaluate(([method, rest]) => window.chatProjects[method](...rest), [name, args]);
  return { context, page, errors, call };
}

const shot = async (page, name) => {
  if (!process.env.SCREENSHOT_DIR) return;
  await page.waitForTimeout(400);
  await page.screenshot({ path: join(process.env.SCREENSHOT_DIR, `${name}.png`) });
};

const rowIds = (page) =>
  page
    .locator('[data-chat-project-row]')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-chat-project-row')));
const writes = async (call) =>
  (await call('requests')).filter((request) => request.method !== 'OPEN');
const location = (page) => page.locator('[data-location]').getAttribute('data-location');
const reached = (page, path) => page.locator(`[data-location="${path}"]`).waitFor();

async function menuAction(page, n, action) {
  const row = page.locator(`[data-chat-project-row="${id(n)}"]`);
  await row.hover();
  await row.getByRole('button', { name: 'Session actions' }).click();
  await page.getByRole('menuitem', { name: action }).click();
}

{
  const { context, page, errors, call } = await open({ viewport: { width: 1440, height: 900 } });

  // Newest activity first, the last update standing in for none, no archived chat (4).
  assert.deepEqual(await rowIds(page), [id(2), id(5), id(3), id(1), id(6)]);
  // A chat without its own title shows the agent's.
  assert.match(
    await page.locator(`[data-chat-project-row="${id(2)}"]`).textContent(),
    /Poetry for the train/,
  );
  await shot(page, 'chat-projects-home-dark-desktop');

  // The search reads the title and the agent title, every word, ignoring case.
  const search = page.getByRole('searchbox', { name: 'Search chat titles' });
  await search.fill('garden');
  assert.deepEqual(await rowIds(page), [id(3)]);
  await search.fill('SOIL seeds');
  assert.deepEqual(await rowIds(page), [id(3)], 'the agent title is searched too');
  await search.fill('poetry');
  assert.deepEqual(await rowIds(page), [id(2)]);
  await search.fill('main');
  assert.deepEqual(await rowIds(page), [], 'the branch is not a title');
  assert.match(await page.locator('[data-chat-project-home]').textContent(), /No chat title/);
  await search.press('Escape');
  assert.equal(await search.inputValue(), '');
  assert.equal((await rowIds(page)).length, 5);

  // Rename is the existing session rename: one PATCH with the title.
  await menuAction(page, 1, 'Rename');
  const rename = page.getByRole('dialog', { name: 'Rename session' });
  await rename.getByRole('textbox').fill('Summer novels to read');
  await rename.getByRole('button', { name: 'Rename' }).click();
  await rename.waitFor({ state: 'hidden' });
  await page
    .locator(`[data-chat-project-row="${id(1)}"]`, { hasText: 'Summer novels to read' })
    .waitFor();
  assert.deepEqual(await writes(call), [
    { method: 'PATCH', path: `/api/sessions/${id(1)}`, body: { title: 'Summer novels to read' } },
  ]);

  // Archive is the existing archive route, and the chat leaves the list.
  await menuAction(page, 5, 'Archive');
  await page.locator(`[data-chat-project-row="${id(5)}"]`).waitFor({ state: 'detached' });
  assert.deepEqual((await writes(call)).slice(1), [
    { method: 'POST', path: `/api/sessions/${id(5)}/archive` },
  ]);
  assert.deepEqual(await rowIds(page), [id(2), id(3), id(1), id(6)]);
  // Choosing Rename or Archive in a row's menu never opens that chat.
  assert.equal(await location(page), `/project/${PROJECT}`);

  // Instructions are offered and asked for once.
  await page.getByRole('button', { name: 'Instructions' }).click();
  assert.deepEqual(
    (await call('requests')).filter((request) => request.method === 'OPEN'),
    [{ method: 'OPEN', path: 'CLAUDE.md' }],
  );

  // New chat: no branch, base branch or directory choice, and none is sent.
  await page.getByRole('button', { name: 'New chat' }).click();
  const dialog = page.getByRole('dialog', { name: 'New chat' });
  await dialog.waitFor();
  assert.match(await dialog.textContent(), /Starts a chat in/);
  for (const label of ['Base branch', 'Use separate branch', 'Use separate directory'])
    assert.equal(await dialog.getByText(label).count(), 0, `${label} is not offered`);
  assert.equal(await dialog.getByText(/commits straight to/).count(), 0);
  await shot(page, 'chat-projects-new-chat-dark-desktop');
  await dialog.getByRole('button', { name: 'Start chat' }).click();
  await dialog.waitFor({ state: 'hidden' });
  const created = (await writes(call)).filter((request) => request.path === '/api/sessions');
  assert.deepEqual(created, [
    {
      method: 'POST',
      path: '/api/sessions',
      body: {
        project_id: PROJECT,
        account_id: 1,
        separate_branch: false,
        separate_worktree: false,
      },
    },
  ]);

  // A row opens its chat by navigating to it, as a sidebar row does.
  await page.locator(`[data-chat-project-row="${id(2)}"]`).click();
  await reached(page, `/project/${PROJECT}/session/${id(2)}`);

  // New chat project: the field shows the real default and no parent is sent for it.
  await call('openChatProject');
  const create = page.getByRole('dialog', { name: 'New chat project' });
  await create.waitFor();
  const folder = create.getByLabel('Folder', { exact: true });
  assert.equal(await folder.inputValue(), '~/puddle-chats');
  await create.getByLabel('Name', { exact: true }).fill('Trip planning');
  assert.notEqual(await create.getByLabel('Abbreviation', { exact: true }).inputValue(), '');
  await shot(page, 'chat-projects-create-dark-desktop');
  await create.getByRole('button', { name: 'Create chat project' }).click();
  await create.waitFor({ state: 'hidden' });
  const posted = (await writes(call)).filter((request) => request.path === '/api/projects/chat');
  assert.equal(posted.length, 1);
  assert.equal(posted[0].body.name, 'Trip planning');
  assert.equal(posted[0].body.profile_id, '0000000001');
  assert.equal('parent' in posted[0].body, false, 'the configured root is not sent as a parent');
  await reached(page, '/project/00000000c3');

  // Light theme, the same home.
  await page.goto(fixture());
  await page.locator('[data-chat-project-row]').first().waitFor();
  await call('theme', 'light');
  await shot(page, 'chat-projects-home-light-desktop');
  await call('openChatProject');
  await page.getByRole('dialog', { name: 'New chat project' }).waitFor();
  await shot(page, 'chat-projects-create-light-desktop');
  assert.deepEqual(errors, []);
  await context.close();
}
{
  // A configured root shows as itself, and an edited folder becomes the parent.
  const { context, page, errors, call } = await open(
    { viewport: { width: 1440, height: 900 } },
    '?root=/srv/chats',
  );
  await call('openChatProject');
  const create = page.getByRole('dialog', { name: 'New chat project' });
  const folder = create.getByLabel('Folder', { exact: true });
  await folder.waitFor();
  assert.equal(await folder.inputValue(), '/srv/chats');
  await folder.fill('/srv/other');
  await create.getByLabel('Name', { exact: true }).fill('Recipes');
  await create.getByRole('button', { name: 'Create chat project' }).click();
  await create.waitFor({ state: 'hidden' });
  const posted = (await call('requests')).filter((r) => r.path === '/api/projects/chat');
  assert.equal(posted[0].body.parent, '/srv/other');
  assert.deepEqual(errors, []);
  await context.close();
}
// Past-chat search in the home (memory and history M11b): "In messages" under the title rows,
// asked with scope `chats` and the project, through the preview's synthetic replies.
const searchbox = (page) => page.getByRole('searchbox', { name: 'Search chat titles' });
const hits = (page) => page.locator('[data-history-hit]');
/** From an empty field, set the text as typing does and read the DOM in the same task. */
const typeAndRead = (page, text) =>
  page.evaluate((value) => {
    const input = document.querySelector('input[aria-label="Search chat titles"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const home = document.querySelector('[data-chat-project-home]');
    return {
      value: input.value,
      rows: [...document.querySelectorAll('[data-chat-project-row]')].map((row) =>
        row.getAttribute('data-chat-project-row'),
      ),
      noTitle: home.textContent.includes('No chat title matches.'),
      hits: document.querySelectorAll('[data-history-hit]').length,
    };
  }, text);
for (const theme of ['dark', 'light']) {
  const { context, page, errors, call } = await open({ viewport: { width: 1440, height: 900 } });
  await call('theme', theme);
  const field = searchbox(page);
  assert.equal(await field.getAttribute('aria-controls'), null, 'no results list yet');

  // Title rows come in the keystroke's own render, before any message result.
  const first = await typeAndRead(page, 'novels');
  assert.equal(first.value, 'novels');
  assert.deepEqual(first.rows, [id(1)], 'the title rows already match the text');
  assert.equal(first.noTitle, false);
  assert.equal(first.hits, 0, 'no message result in the keystroke render');
  const heading = page.getByRole('heading', { name: 'In messages', exact: true });
  await heading.waitFor();
  await hits(page).first().waitFor();
  assert.equal(await hits(page).count(), 2);
  const titleBox = await page.locator(`[data-chat-project-row="${id(1)}"]`).boundingBox();
  const headingBox = await heading.boundingBox();
  assert.ok(headingBox.y > titleBox.y, 'In messages sits below the title rows');
  assert.equal(
    await page.getByRole('listbox', { name: 'In messages' }).count(),
    1,
    'the heading names the results',
  );
  assert.equal(
    await page.locator('[data-history-hit][data-chat-project-row]').count(),
    0,
    'a hit is never a chat row',
  );
  const asked = await call('searches');
  assert.equal(asked.length, 1, `one search: ${JSON.stringify(asked)}`);
  const query = new URL(asked[0], 'http://fixture').searchParams;
  assert.equal(query.get('q'), 'novels');
  assert.equal(query.get('scope'), 'chats');
  assert.equal(query.get('project'), PROJECT);
  const listId = await page.getByRole('listbox', { name: 'In messages' }).getAttribute('id');
  assert.equal(await field.getAttribute('aria-controls'), listId);
  await shot(page, `chat-projects-search-${theme}-desktop`);

  // ArrowDown makes a hit active, Escape clears only the hit, a second Escape the field.
  await field.press('ArrowDown');
  const active = page.locator('[data-history-hit][data-active]');
  await active.waitFor();
  assert.equal(await active.getAttribute('aria-selected'), 'true');
  assert.equal(await field.getAttribute('aria-activedescendant'), await active.getAttribute('id'));
  await shot(page, `chat-projects-search-active-${theme}-desktop`);
  await field.press('Escape');
  await active.waitFor({ state: 'detached' });
  assert.equal(await field.inputValue(), 'novels', 'the first Escape clears only the hit');
  assert.equal(await field.getAttribute('aria-activedescendant'), null);
  await field.press('Escape');
  assert.equal(await field.inputValue(), '', 'the second Escape clears the field');
  assert.equal((await rowIds(page)).length, 5);
  await heading.waitFor({ state: 'detached' });
  const before = (await call('searches')).length;
  await page.waitForTimeout(1000);
  assert.equal((await call('searches')).length, before, 'no search follows a cleared field');

  // A project whose search covered only its newest chats says so, never "No messages match.".
  await field.fill('projectcut');
  const status = page.locator('[data-history-search-status]');
  await status.locator('[data-history-search-note]').waitFor();
  assert.equal(
    await status.locator('[data-history-search-line]').textContent(),
    "No messages match in this project's newest chats.",
  );
  assert.deepEqual(await status.locator('[data-history-search-note]').allTextContents(), [
    'This project has more chats than one search covers, so only its newest chats were searched.',
  ]);
  assert.equal((await status.textContent()).includes('No messages match.'), false);
  assert.match(await page.locator('[data-chat-project-home]').textContent(), /No chat title/);

  // Enter opens the active session hit with the chat reveal in router state.
  await field.fill('novels');
  await hits(page).first().waitFor();
  await field.press('ArrowDown');
  await active.waitFor();
  await field.press('Enter');
  await reached(page, `/project/${PROJECT}/session/${id(1)}`);
  assert.equal(await page.locator('[data-location]').getAttribute('data-reveal'), id(1));
  assert.deepEqual(errors, []);
  await context.close();
}
for (const theme of ['dark', 'light']) {
  // Phone width: title rows, the heading and message results fit.
  const { context, page, errors, call } = await open({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  await call('theme', theme);
  await searchbox(page).fill('novels');
  await hits(page).first().waitFor();
  const box = await hits(page).first().boundingBox();
  assert.ok(box.x + box.width <= 390, `a hit fits the phone width (${JSON.stringify(box)})`);
  await shot(page, `chat-projects-search-${theme}-phone`);
  assert.deepEqual(errors, []);
  await context.close();
}
{
  // Phone width on a touch screen: the row actions are shown without hover and the targets
  // are large enough to tap.
  const { context, page, errors, call } = await open({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const actions = page
    .locator(`[data-chat-project-row="${id(2)}"]`)
    .getByRole('button', { name: 'Session actions' });
  const opacity = await actions.evaluate((button) =>
    Number(getComputedStyle(button.parentElement).opacity),
  );
  assert.equal(opacity, 1, 'the actions show without hover on a touch screen');
  const box = await page.locator(`[data-chat-project-row="${id(2)}"]`).boundingBox();
  assert.ok(box.height >= 40, `a row is tall enough to tap (${box.height})`);
  assert.ok(box.x + box.width <= 390, `the list fits the phone width (${JSON.stringify(box)})`);
  await shot(page, 'chat-projects-home-dark-phone');
  await call('openChatProject');
  await page.getByRole('dialog', { name: 'New chat project' }).waitFor();
  await shot(page, 'chat-projects-create-dark-phone');
  await page.keyboard.press('Escape');
  await call('theme', 'light');
  await shot(page, 'chat-projects-home-light-phone');
  await call('openChatProject');
  await page.getByRole('dialog', { name: 'New chat project' }).waitFor();
  await shot(page, 'chat-projects-create-light-phone');
  assert.deepEqual(errors, []);
  await context.close();
}
await browser.close();
console.log('chat-projects: ok');
