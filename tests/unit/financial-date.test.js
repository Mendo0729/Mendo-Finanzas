import assert from 'node:assert/strict';
import test from 'node:test';

import {
  dateMonthStart,
  financialDateKey,
  financialToday,
} from '../../src/core/utils/financial-date.js';

test('la fecha financiera sigue el día civil de Panamá, incluso después de medianoche UTC', () => {
  assert.equal(financialDateKey(new Date('2026-12-24T00:30:00Z')), '2026-12-23');
  assert.equal(financialDateKey(new Date('2026-12-24T04:59:59Z')), '2026-12-23');
  assert.equal(financialDateKey(new Date('2026-12-24T05:00:00Z')), '2026-12-24');
});

test('el cambio de mes y año se determina primero en Panamá', () => {
  const newYearUtc = new Date('2027-01-01T02:00:00Z');
  assert.equal(financialToday(newYearUtc).toISOString(), '2026-12-31T00:00:00.000Z');
  assert.equal(
    dateMonthStart(financialToday(newYearUtc)).toISOString(),
    '2026-12-01T00:00:00.000Z',
  );
  const newYearPanama = new Date('2027-01-01T05:00:00Z');
  assert.equal(
    dateMonthStart(financialToday(newYearPanama)).toISOString(),
    '2027-01-01T00:00:00.000Z',
  );
});
