const test = require("node:test");
const assert = require("node:assert/strict");
const { reportWindow } = require("../api/weekly-revenue.js");
const { fallbackWeekWindow, loadDdWeekWindow } = require("../api/fitness-metrics.js");

const THURSDAY_3PM_AEDT = new Date("2026-12-03T04:00:00.000Z");
const FRIDAY_8AM_AEDT = new Date("2026-12-03T21:00:00.000Z");
const WEEK = {
  dateFrom: "23/11/2026",
  dateTo: "29/11/2026",
  weekEnding: "2026-11-29"
};

function storedRevenue(payload) {
  return async () => ({
    statusCode: 200,
    stream: new Blob([JSON.stringify(payload)]).stream()
  });
}

test("a Thursday afternoon run selects the same Mon-Sun week as Friday morning", () => {
  const thursday = reportWindow(new URLSearchParams(), THURSDAY_3PM_AEDT);
  const friday = reportWindow(new URLSearchParams(), FRIDAY_8AM_AEDT);

  assert.equal(thursday.dateFrom, WEEK.dateFrom);
  assert.equal(thursday.dateTo, WEEK.dateTo);
  assert.equal(thursday.weekEnding, WEEK.weekEnding);
  assert.equal(friday.dateFrom, thursday.dateFrom);
  assert.equal(friday.dateTo, thursday.dateTo);
  assert.equal(friday.weekEnding, thursday.weekEnding);
});

test("fitness uses the stored revenue week, and the same Thursday week when that store is missing", async () => {
  const stored = await loadDdWeekWindow(storedRevenue({
    dateFrom: WEEK.dateFrom,
    dateTo: WEEK.dateTo
  }));
  assert.deepEqual(stored, { dateFrom: WEEK.dateFrom, dateTo: WEEK.dateTo });

  const missing = await loadDdWeekWindow(async () => null);
  assert.equal(missing, null);

  const thursday = fallbackWeekWindow(THURSDAY_3PM_AEDT);
  const friday = fallbackWeekWindow(FRIDAY_8AM_AEDT);
  assert.equal(thursday.dateFrom, WEEK.dateFrom);
  assert.equal(thursday.dateTo, WEEK.dateTo);
  assert.equal(thursday.period, WEEK.weekEnding);
  assert.equal(friday.dateFrom, thursday.dateFrom);
  assert.equal(friday.dateTo, thursday.dateTo);
  assert.equal(friday.period, thursday.period);
});
