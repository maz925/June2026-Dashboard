const test = require("node:test");
const assert = require("node:assert/strict");
const { reportWindow: revenueReportWindow } = require("../api/weekly-revenue.js");
const {
  handlePosMetrics,
  reportWindow,
  rollingTwelveWeekWindow,
  STORAGE_PATH
} = require("../api/pos-metrics.js");
const { handleFreshness } = require("../api/freshness.js");

const THURSDAY_3PM_AEDT = new Date("2026-12-03T04:00:00.000Z");
const POS_CRON_AEDT = new Date("2026-12-03T05:00:00.000Z");
const FRIDAY_8AM_AEDT = new Date("2026-12-03T21:00:00.000Z");
const WEEK = {
  dateFrom: "23/11/2026",
  dateTo: "29/11/2026",
  weekEnding: "2026-11-29"
};
const PREVIOUS_UPDATED = "2026-11-27T01:00:00.000Z";
const CSV = [
  "Revenue Type,Description,Transaction Category,Payment Status,Gross Revenue",
  "Retail,Sample Water,Food,Paid,11.00",
  "Membership,Sample Membership,Membership,Paid,22.00"
].join("\n");

function mockResponse() {
  return {
    statusCode: 0,
    body: null,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    end() { return this; }
  };
}

function stored(json) {
  return { statusCode: 200, json };
}

function previousPos() {
  return {
    updated: PREVIOUS_UPDATED,
    clubs: [{
      club: "Woolooware",
      dateFrom: "04/09/2026",
      dateTo: "26/11/2026",
      periodMode: "rolling12Weeks",
      totalSales: 0,
      transactionCount: 0,
      foodAndBeverage: 0,
      merchandise: 0,
      fees: 0,
      other: 0,
      topProducts: []
    }]
  };
}

function useCronEnv() {
  const previous = {
    CRON_SECRET: process.env.CRON_SECRET,
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    FRESHNESS_SECRET: process.env.FRESHNESS_SECRET
  };
  process.env.CRON_SECRET = "cron-test-secret";
  process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
  process.env.FRESHNESS_SECRET = "fresh-test-secret";
  return () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

test("a Thursday POS run uses the same Mon-Sun week as weekly revenue", () => {
  const revenue = revenueReportWindow(new URLSearchParams(), THURSDAY_3PM_AEDT);
  const atRevenueCron = reportWindow(new URLSearchParams(), THURSDAY_3PM_AEDT);
  const atPosCron = reportWindow(new URLSearchParams(), POS_CRON_AEDT);
  const friday = reportWindow(new URLSearchParams(), FRIDAY_8AM_AEDT);

  assert.equal(revenue.dateFrom, WEEK.dateFrom);
  assert.equal(revenue.dateTo, WEEK.dateTo);
  assert.equal(atRevenueCron.dateFrom, revenue.dateFrom);
  assert.equal(atRevenueCron.dateTo, revenue.dateTo);
  assert.equal(atRevenueCron.weekEnding, revenue.weekEnding);
  assert.equal(atRevenueCron.periodMode, "week");
  assert.equal(atPosCron.dateFrom, WEEK.dateFrom);
  assert.equal(atPosCron.dateTo, WEEK.dateTo);
  assert.equal(atPosCron.weekEnding, WEEK.weekEnding);
  assert.equal(friday.dateFrom, atPosCron.dateFrom);
  assert.equal(friday.dateTo, atPosCron.dateTo);
  assert.equal(friday.weekEnding, atPosCron.weekEnding);
});

test("explicit POS dates stay on the range the Update button sends", () => {
  const manual = reportWindow(new URLSearchParams({
    date_from: "02/11/2026",
    date_to: "08/11/2026"
  }), POS_CRON_AEDT);
  assert.equal(manual.dateFrom, "02/11/2026");
  assert.equal(manual.dateTo, "08/11/2026");
  assert.equal(manual.periodMode, "custom");

  const rolling = rollingTwelveWeekWindow(POS_CRON_AEDT);
  const selectedRolling = reportWindow(new URLSearchParams({
    date_from: rolling.dateFrom,
    date_to: rolling.dateTo
  }), POS_CRON_AEDT);
  assert.equal(selectedRolling.periodMode, "rolling12Weeks");
  assert.notEqual(selectedRolling.dateTo, WEEK.dateTo);

  const selectedWeek = reportWindow(new URLSearchParams({
    date_from: WEEK.dateFrom,
    date_to: WEEK.dateTo
  }), POS_CRON_AEDT);
  assert.equal(selectedWeek.periodMode, "week");
  assert.equal(selectedWeek.weekEnding, WEEK.weekEnding);
});

test("an unauthenticated POS pull returns 401 and does not download or store", async () => {
  const restore = useCronEnv();
  let downloads = 0;
  let writes = 0;
  try {
    const denied = mockResponse();
    await handlePosMetrics({
      method: "GET",
      url: "/api/pos-metrics",
      headers: {}
    }, denied, {
      now: POS_CRON_AEDT,
      downloadCoreReportCsv: async () => { downloads += 1; return CSV; },
      put: async () => { writes += 1; return {}; }
    });
    assert.equal(denied.statusCode, 401);
    assert.equal(denied.body.error, "Sign in required");
    assert.equal(JSON.stringify(denied.body).includes("cron-test-secret"), false);

    const wrong = mockResponse();
    await handlePosMetrics({
      method: "GET",
      url: "/api/pos-metrics",
      headers: { authorization: "Bearer wrong-secret" }
    }, wrong, {
      now: POS_CRON_AEDT,
      downloadCoreReportCsv: async () => { downloads += 1; return CSV; },
      put: async () => { writes += 1; return {}; }
    });
    assert.equal(wrong.statusCode, 401);
    assert.equal(downloads, 0);
    assert.equal(writes, 0);
  } finally {
    restore();
  }
});

test("the Thursday cron stores the reporting week and freshness follows that timestamp", async () => {
  const restore = useCronEnv();
  const calls = [];
  let written = null;
  try {
    const response = mockResponse();
    await handlePosMetrics({
      method: "GET",
      url: "/api/pos-metrics",
      headers: { authorization: "Bearer cron-test-secret" }
    }, response, {
      now: POS_CRON_AEDT,
      get: async () => stored(previousPos()),
      put: async (pathname, text, options) => {
        assert.equal(pathname, STORAGE_PATH);
        assert.equal(options.access, "private");
        assert.equal(options.allowOverwrite, true);
        written = JSON.parse(text);
        return { url: "https://example.blob/pos" };
      },
      downloadCoreReportCsv: async (args) => {
        calls.push(args);
        return CSV;
      }
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.stored, true);
    assert.equal(written.updated, POS_CRON_AEDT.toISOString());
    assert.notEqual(written.updated, PREVIOUS_UPDATED);
    assert.equal(written.dateFrom, WEEK.dateFrom);
    assert.equal(written.dateTo, WEEK.dateTo);
    assert.equal(written.periodMode, "week");
    assert.deepEqual(written.clubs.map((row) => row.club), [
      "Bankstown",
      "Wetherill Park",
      "580G",
      "Woolooware"
    ]);
    assert.ok(written.clubs.every((row) =>
      row.dateFrom === WEEK.dateFrom &&
      row.dateTo === WEEK.dateTo &&
      row.periodMode === "week" &&
      row.totalSales === 10
    ));
    assert.equal(written.totals.totalSales, 40);
    assert.equal(written.totals.transactionCount, 4);
    assert.deepEqual(calls.map((call) => call.locationName), [
      "UFC GYM Bankstown",
      "UFC GYM Wetherill Park",
      "580G",
      "UFC GYM Woolooware"
    ]);
    assert.ok(calls.every((call) => call.dateFrom === WEEK.dateFrom && call.dateTo === WEEK.dateTo));

    const fresh = mockResponse();
    await handleFreshness({
      method: "GET",
      headers: { authorization: "Bearer fresh-test-secret" }
    }, fresh, {
      now: POS_CRON_AEDT,
      get: async (path) => path === STORAGE_PATH ? stored(written) : null
    });
    assert.equal(fresh.statusCode, 200);
    assert.equal(fresh.body.pos.status, "ok");
    assert.equal(fresh.body.pos.updated, POS_CRON_AEDT.toISOString());
    assert.equal(JSON.stringify(fresh.body).includes("totalSales"), false);
    assert.equal(JSON.stringify(fresh.body).includes("Sample Water"), false);
  } finally {
    restore();
  }
});

test("Update POS still pulls the dates and club on the form", async () => {
  const restore = useCronEnv();
  const calls = [];
  try {
    const response = mockResponse();
    await handlePosMetrics({
      method: "GET",
      url: "/api/pos-metrics?club=Bankstown&date_from=02/11/2026&date_to=08/11/2026",
      headers: { authorization: "Bearer cron-test-secret" }
    }, response, {
      now: POS_CRON_AEDT,
      get: async () => stored(previousPos()),
      put: async (pathname, text) => {
        const payload = JSON.parse(text);
        assert.equal(pathname, STORAGE_PATH);
        const bankstown = payload.clubs.find((row) => row.club === "Bankstown");
        const woolooware = payload.clubs.find((row) => row.club === "Woolooware");
        assert.equal(bankstown.dateFrom, "02/11/2026");
        assert.equal(bankstown.dateTo, "08/11/2026");
        assert.equal(bankstown.periodMode, "custom");
        assert.equal(woolooware.dateFrom, "04/09/2026");
        assert.equal(woolooware.dateTo, "26/11/2026");
        return { url: "https://example.blob/pos" };
      },
      downloadCoreReportCsv: async (args) => {
        calls.push(args);
        return CSV;
      }
    });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(calls, [{
      locationName: "UFC GYM Bankstown",
      dateFrom: "02/11/2026",
      dateTo: "08/11/2026"
    }]);
  } finally {
    restore();
  }
});

test("a club that fails to pull keeps its previous row and a total failure does not store", async () => {
  const restore = useCronEnv();
  try {
    let written = null;
    const partial = mockResponse();
    await handlePosMetrics({
      method: "GET",
      url: "/api/pos-metrics",
      headers: { authorization: "Bearer cron-test-secret" }
    }, partial, {
      now: POS_CRON_AEDT,
      get: async () => stored(previousPos()),
      put: async (pathname, text) => {
        written = JSON.parse(text);
        return { url: "https://example.blob/pos" };
      },
      downloadCoreReportCsv: async ({ locationName }) => {
        if (locationName === "UFC GYM Woolooware") throw new Error("synthetic pull failed");
        return CSV;
      }
    });
    assert.equal(partial.statusCode, 207);
    assert.equal(written.updated, POS_CRON_AEDT.toISOString());
    const woolooware = written.clubs.find((row) => row.club === "Woolooware");
    const bankstown = written.clubs.find((row) => row.club === "Bankstown");
    assert.equal(woolooware.dateFrom, "04/09/2026");
    assert.equal(woolooware.dateTo, "26/11/2026");
    assert.equal(bankstown.dateFrom, WEEK.dateFrom);
    assert.equal(bankstown.dateTo, WEEK.dateTo);
    assert.equal(written.failures.length, 1);
    assert.equal(written.failures[0].club, "Woolooware");

    let writes = 0;
    const failed = mockResponse();
    await handlePosMetrics({
      method: "GET",
      url: "/api/pos-metrics",
      headers: { authorization: "Bearer cron-test-secret" }
    }, failed, {
      now: POS_CRON_AEDT,
      get: async () => stored(previousPos()),
      put: async () => { writes += 1; return {}; },
      downloadCoreReportCsv: async () => { throw new Error("synthetic pull failed"); }
    });
    assert.equal(failed.statusCode, 500);
    assert.equal(writes, 0);
    assert.equal(JSON.stringify(failed.body).includes("cron-test-secret"), false);
  } finally {
    restore();
  }
});
