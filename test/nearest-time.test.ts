// The year of the reset date, which Flow leaves out. Flow itself can't be made to show these days.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nearestTime } from '../src/status.ts';

process.env.TZ = 'America/Sao_Paulo';

const january6 = { date: { month: 0, day: 6 }, hour: 8, minute: 36 };
const december31 = { date: { month: 11, day: 31 }, hour: 8, minute: 36 };
const february29 = { date: { month: 1, day: 29 }, hour: 8, minute: 36 };
const everyDay = { hour: 10, minute: 52 };

for (const [name, now, shown, expected] of [
  ['weeks before', '2026-12-11T12:00', january6, '2027-01-06T08:36-03:00'],
  ['just before New Year, reset after it', '2026-12-31T23:59', january6, '2027-01-06T08:36-03:00'],
  ['just after New Year, reset before it', '2027-01-01T00:01', december31, '2026-12-31T08:36-03:00'],
  ['on the reset day, before the reset', '2027-01-06T08:35', january6, '2027-01-06T08:36-03:00'],
  ['on the reset day, after the reset', '2027-01-06T23:59', january6, '2027-01-06T08:36-03:00'],
  ['two days after a reset that the page still shows', '2027-01-08T12:00', january6, '2027-01-06T08:36-03:00'],
  ['29 February, weeks before', '2028-02-01T12:00', february29, '2028-02-29T08:36-03:00'],
  ['29 February, the day after', '2028-03-01T12:00', february29, '2028-02-29T08:36-03:00'],
  ['every day, later today', '2026-12-12T10:51', everyDay, '2026-12-12T10:52-03:00'],
  ['every day, tomorrow', '2026-12-31T10:52', everyDay, '2027-01-01T10:52-03:00'],
] as const)
  test(`the reset date is complete: ${name}`, () => {
    assert.equal(nearestTime({ ...shown, now: new Date(now).getTime() }), expected);
  });
