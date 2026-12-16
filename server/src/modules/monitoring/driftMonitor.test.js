import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeNextRunAt,
  evaluateDrift,
  validateMonitorConfigInput,
} from './driftMonitor.js';

test('computeNextRunAt calculates 24h for daily, 7d for weekly, and null for off', () => {
  const base = new Date('2026-12-16T12:00:00.000Z');

  assert.equal(computeNextRunAt('off', base), null);
  assert.equal(computeNextRunAt('daily', base)?.toISOString(), '2026-12-17T12:00:00.000Z');
  assert.equal(computeNextRunAt('weekly', base)?.toISOString(), '2026-12-23T12:00:00.000Z');
});

test('evaluateDrift differentiates healthy runs from score drops, new regressions, and sub-80 scores', () => {
  const healthy = evaluateDrift({
    previousScore: 90,
    currentScore: 92,
    newFindingsCount: 0,
  });
  assert.equal(healthy.driftDetected, false);
  assert.deepEqual(healthy.reasons, []);

  const dropped = evaluateDrift({
    previousScore: 92,
    currentScore: 86,
    newFindingsCount: 0,
  });
  assert.equal(dropped.driftDetected, true);
  assert.match(dropped.reasons[0], /dropped from 92\/100 to 86\/100/i);

  const newRegressions = evaluateDrift({
    previousScore: 90,
    currentScore: 90,
    newFindingsCount: 2,
  });
  assert.equal(newRegressions.driftDetected, true);
  assert.match(newRegressions.reasons[0], /2 new regression findings detected/i);

  const sub80 = evaluateDrift({
    previousScore: null,
    currentScore: 76,
    newFindingsCount: 0,
  });
  assert.equal(sub80.driftDetected, true);
  assert.match(sub80.reasons[0], /below 80\/100/i);
});

test('validateMonitorConfigInput rejects enabling monitoring when project live_url is missing', () => {
  const noUrlResult = validateMonitorConfigInput({
    project: { id: 'proj-1', live_url: null },
    frequency: 'daily',
    alertEmail: true,
  });
  assert.equal(noUrlResult.valid, false);
  assert.equal(noUrlResult.statusCode, 400);
  assert.match(noUrlResult.error, /Live Deployment URL/i);

  const offWithoutUrl = validateMonitorConfigInput({
    project: { id: 'proj-1', live_url: '' },
    frequency: 'off',
    alertEmail: false,
  });
  assert.equal(offWithoutUrl.valid, true);
  assert.equal(offWithoutUrl.frequency, 'off');
  assert.equal(offWithoutUrl.alertEmail, false);
  assert.equal(offWithoutUrl.nextRunAt, null);

  const validWeekly = validateMonitorConfigInput({
    project: { id: 'proj-1', live_url: 'https://app.example.com' },
    frequency: 'weekly',
    alertEmail: true,
  });
  assert.equal(validWeekly.valid, true);
  assert.equal(validWeekly.frequency, 'weekly');
  assert.ok(validWeekly.nextRunAt instanceof Date);
});
