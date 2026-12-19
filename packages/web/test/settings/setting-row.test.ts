/**
 * SettingRow's optional `detail` (memory and history M14b): without it the
 * markup is exactly what every existing row renders, and with it the detail
 * sits outside the label, so a click on it never toggles the control.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { SettingRow } from '../../src/features/settings/parts';

const control = createElement('button', { id: 'x', type: 'button' }, 'switch');

it('renders the same markup as before without a detail', () => {
  const html = renderToStaticMarkup(
    createElement(SettingRow, { label: 'Label', description: 'Words', htmlFor: 'x' }, control),
  );
  expect(html).toBe(
    '<div class="flex items-center gap-4 py-2.5"><label for="x" class="flex min-w-0 flex-1 flex-col gap-0.5"><span class="text-sm text-fg">Label</span><span class="text-xs text-fg-muted">Words</span></label><div class="flex shrink-0 items-center gap-2"><button id="x" type="button">switch</button></div></div>',
  );
});

it('renders a detail below the label and control, outside the label', () => {
  const detail = createElement('p', { 'data-detail': '' }, 'a line');
  const html = renderToStaticMarkup(
    createElement(
      SettingRow,
      { label: 'Label', description: 'Words', htmlFor: 'x', detail },
      control,
    ),
  );
  expect(html).toBe(
    '<div class="flex flex-col py-2.5"><div class="flex items-center gap-4"><label for="x" class="flex min-w-0 flex-1 flex-col gap-0.5"><span class="text-sm text-fg">Label</span><span class="text-xs text-fg-muted">Words</span></label><div class="flex shrink-0 items-center gap-2"><button id="x" type="button">switch</button></div></div><p data-detail="">a line</p></div>',
  );
  const label = html.slice(html.indexOf('<label'), html.indexOf('</label>'));
  expect(label).not.toContain('data-detail');
});
