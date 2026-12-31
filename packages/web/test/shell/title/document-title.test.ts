import { afterEach, expect, it, vi } from 'vitest';
import { registerDocumentTitle } from '../../../src/features/shell/title/document-title';

const releases: (() => void)[] = [];
function title(scope: Parameters<typeof registerDocumentTitle>[0], value: string) {
  const release = registerDocumentTitle(scope, value);
  releases.push(release);
  return release;
}
afterEach(() => {
  releases.reverse().forEach((release) => release());
  releases.length = 0;
  vi.unstubAllGlobals();
});

it('keeps project identity through host title changes and restores the latest host title on exit', () => {
  vi.stubGlobal('document', { title: 'Home — localhost' });
  title('hostname', 'Laptop');
  const leaveProject = title('page', 'Project');
  expect(document.title).toBe('Project — Laptop');
  title('hostname', 'Other host');
  expect(document.title).toBe('Project — Other host');
  leaveProject();
  expect(document.title).toBe('Home — Other host');
});

it('does not let an old workspace cleanup erase its replacement', () => {
  vi.stubGlobal('document', { title: 'Home — localhost' });
  title('hostname', 'Laptop');
  const leaveOld = title('page', 'Old project');
  const leaveNew = title('page', 'New project');
  leaveOld();
  expect(document.title).toBe('New project — Laptop');
  leaveNew();
  expect(document.title).toBe('Home — Laptop');
});

it('shows settings above the live page and updates the hostname independently', () => {
  vi.stubGlobal('document', { title: '' });
  vi.stubGlobal('location', { hostname: 'gateway' });
  title('page', 'Choose Profile');
  expect(document.title).toBe('Choose Profile — gateway');
  const close = title('settings', 'Settings');
  title('hostname', 'Laptop');
  title('page', 'Review layout');
  expect(document.title).toBe('Settings — Laptop');
  close();
  expect(document.title).toBe('Review layout — Laptop');
});
