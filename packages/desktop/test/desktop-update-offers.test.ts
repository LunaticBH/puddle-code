import { expect, it } from 'vitest';
import { DesktopUpdateOffers } from '../src/desktop-update-offers.js';

const day = 24 * 60 * 60 * 1000;

it('waits a full day from the actual offer, even after late checks or window handoffs', () => {
  let now = 1000;
  const offers = new DesktopUpdateOffers(() => now);

  expect(offers.take('0.7.0')).toEqual({ version: '0.7.0', retryInMs: day });
  now += day - 1;
  expect(offers.take('0.7.0')).toEqual({ version: null, retryInMs: 1 });
  now += 5001;
  expect(offers.take('0.7.0')).toEqual({ version: '0.7.0', retryInMs: day });
  expect(offers.take('0.7.0')).toEqual({ version: null, retryInMs: day });
  now += day - 5000;
  expect(offers.take('0.7.0')).toEqual({ version: null, retryInMs: 5000 });
  now += 5000;
  expect(offers.take('0.7.0')).toEqual({ version: '0.7.0', retryInMs: day });
});

it('offers a newer staged version and a fresh app process immediately', () => {
  let now = 1000;
  const offers = new DesktopUpdateOffers(() => now);
  offers.take('0.7.0');
  now += 500;

  expect(offers.take('0.7.1')).toEqual({ version: '0.7.1', retryInMs: day });
  now += 500;
  expect(offers.take('0.7.1')).toEqual({ version: null, retryInMs: day - 500 });
  expect(new DesktopUpdateOffers(() => now).take('0.7.1')).toEqual({
    version: '0.7.1',
    retryInMs: day,
  });
});
