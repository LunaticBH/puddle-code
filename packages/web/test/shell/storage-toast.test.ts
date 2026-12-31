import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { StorageStatus } from '@puddle/shared';
import { expect, it } from 'vitest';
import { StorageDetails, storageNotice } from '../../src/features/shell/StorageToast';

const healthy: StorageStatus = {
  checked_at: '2026-11-02T00:00:00Z',
  volumes: [],
  logs_degraded: false,
  database_degraded: false,
};
const low: StorageStatus = {
  ...healthy,
  volumes: [{ path: '/data/puddle', available_bytes: 80, available_inodes: 0, level: 'warning' }],
};

it('has no notification for healthy storage', () => {
  expect(storageNotice(healthy)).toBeNull();
});

it('keeps the same notice as space changes and distinguishes escalation', () => {
  const lessSpace = { ...low, volumes: [{ ...low.volumes[0]!, available_bytes: 6 }] };
  expect(storageNotice(lessSpace)?.key).toBe(storageNotice(low)?.key);
  expect(storageNotice({ ...low, database_degraded: true })?.key).not.toBe(storageNotice(low)?.key);
});

it('puts explicit persistence failures and affected paths in an expandable disclosure', () => {
  const data: StorageStatus = { ...low, database_degraded: true, logs_degraded: true };
  const html = renderToStaticMarkup(createElement(StorageDetails, { data }));
  expect(storageNotice(data)?.title).toContain('Changes cannot be saved');
  expect(html).toContain('<summary');
  expect(html).toContain('Storage details');
  expect(html).toContain('Terminal history is temporarily not being saved');
  expect(html).toContain('/data/puddle');
  expect(html).toContain('0 MiB available');
  expect(html).toContain('0 inodes available');
});
