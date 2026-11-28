const test = require("node:test");
const assert = require("node:assert/strict");
const {
  handleFreshness,
  buildFreshnessReport
} = require("../api/freshness.js");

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

test("freshness returns 503 when FRESHNESS_SECRET is unset and does not read blobs", async () => {
  const previous = process.env.FRESHNESS_SECRET;
  delete process.env.FRESHNESS_SECRET;
  const response = mockResponse();
  let reads = 0;
  await handleFreshness({ method: "GET", headers: { authorization: "Bearer anything" } }, response, {
    get: async () => { reads += 1; return null; }
  });
  assert.equal(response.statusCode, 503);
  assert.equal(reads, 0);
  if (previous === undefined) delete process.env.FRESHNESS_SECRET;
  else process.env.FRESHNESS_SECRET = previous;
});

test("freshness rejects a missing or wrong bearer token", async () => {
  const previous = process.env.FRESHNESS_SECRET;
  process.env.FRESHNESS_SECRET = "fresh-secret";
  const response = mockResponse();
  await handleFreshness({ method: "GET", headers: {} }, response, { get: async () => stored({}) });
  assert.equal(response.statusCode, 401);
  const wrong = mockResponse();
  await handleFreshness({
    method: "GET",
    headers: { authorization: "Bearer other-secret" }
  }, wrong, { get: async () => stored({}) });
  assert.equal(wrong.statusCode, 401);
  if (previous === undefined) delete process.env.FRESHNESS_SECRET;
  else process.env.FRESHNESS_SECRET = previous;
});

test("freshness returns timestamps and member status without figures", () => {
  const report = buildFreshnessReport({
    now: new Date("2026-11-28T20:00:00.000Z"),
    weekly: { updated: "2026-11-26T23:31:39.292Z", rolling: [{ ddActual: 2912364 }] },
    fitness: { updated: "2026-11-27T00:32:58.581Z", rows: [{ actuals: { posRevenue: 999 } }] },
    pos: { updated: "2026-11-27T00:41:58.420Z", totals: { totalSales: 4480 } },
    members: {
      updated: "2026-11-12T20:03:18.210Z",
      dataAsAt: "2026-11-13T00:00:00+11:00",
      monthKey: "2026-11",
      dateTo: "13/11/2026",
      totals: { activeMembers: 5000 },
      clubs: [
        { club: "Bankstown", dateTo: "13/11/2026", activeMembers: 1780 },
        { club: "Wetherill Park", dateTo: "13/11/2026", activeMembers: 1264 },
        { club: "580G", dateTo: "13/11/2026", activeMembers: 1031 },
        { club: "Woolooware", dateTo: "13/11/2026", activeMembers: 1141 }
      ]
    },
    pending: null
  });

  assert.equal(report.weeklyRevenue.updated, "2026-11-26T23:31:39.292Z");
  assert.equal(report.weeklyRevenue.status, "ok");
  assert.equal(report.fitness.updated, "2026-11-27T00:32:58.581Z");
  assert.equal(report.pos.status, "ok");
  assert.equal(report.members.dataAsAt, "2026-11-13T00:00:00+11:00");
  assert.equal(report.members.pending, false);
  assert.deepEqual(report.members.missingClubs, []);
  assert.deepEqual(report.members.clubs.map((row) => row.dateTo), [
    "13/11/2026",
    "13/11/2026",
    "13/11/2026",
    "13/11/2026"
  ]);
  const serialised = JSON.stringify(report);
  assert.equal(serialised.includes("2912364"), false);
  assert.equal(serialised.includes("4480"), false);
  assert.equal(serialised.includes("activeMembers"), false);
  assert.equal(serialised.includes("posRevenue"), false);
});

test("a new month is pending until its clubs are stored", () => {
  const report = buildFreshnessReport({
    now: new Date("2026-12-01T00:30:00.000Z"),
    weekly: null,
    fitness: null,
    pos: null,
    members: {
      updated: "2026-11-28T10:00:00.000Z",
      dataAsAt: "2026-11-28T00:00:00+11:00",
      monthKey: "2026-11",
      clubs: [
        { club: "Bankstown", dateTo: "28/11/2026" },
        { club: "Wetherill Park", dateTo: "28/11/2026" },
        { club: "580G", dateTo: "28/11/2026" },
        { club: "Woolooware", dateTo: "28/11/2026" }
      ]
    },
    pending: {
      monthKey: "2026-12",
      dateFrom: "01/12/2026",
      dateTo: "01/12/2026",
      clubs: [{ club: "Bankstown", dateTo: "01/12/2026", monthKey: "2026-12" }]
    }
  });

  assert.equal(report.weeklyRevenue.status, "missing");
  assert.equal(report.members.currentMonth, "2026-12");
  assert.equal(report.members.pending, true);
  assert.equal(report.members.status, "pending");
  assert.deepEqual(report.members.missingClubs, ["Wetherill Park", "580G", "Woolooware"]);
  assert.equal(report.members.clubs[0].dateTo, "28/11/2026");
});

test("an authorised freshness request reads stored blobs and does not need Hapana", async () => {
  const previous = process.env.FRESHNESS_SECRET;
  process.env.FRESHNESS_SECRET = "fresh-secret";
  const paths = [];
  const response = mockResponse();
  await handleFreshness({
    method: "GET",
    headers: { authorization: "Bearer fresh-secret" }
  }, response, {
    now: new Date("2026-11-28T20:00:00.000Z"),
    get: async (path) => {
      paths.push(path);
      if (path === "weekly-revenue.json") return stored({ updated: "2026-11-26T00:00:00.000Z", rolling: [{ ddActual: 10 }] });
      if (path === "fitness-metrics.json") return stored({ updated: "2026-11-27T00:00:00.000Z" });
      if (path === "pos-metrics.json") return stored({ updated: "2026-11-27T01:00:00.000Z", totals: { totalSales: 20 } });
      if (path === "member-metrics.json") {
        return stored({
          updated: "2026-11-13T00:00:00.000Z",
          dataAsAt: "2026-11-13T00:00:00+11:00",
          monthKey: "2026-11",
          clubs: ["Bankstown", "Wetherill Park", "580G", "Woolooware"].map((club) => ({
            club,
            dateTo: "13/11/2026",
            activeMembers: 100
          }))
        });
      }
      return null;
    }
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.pos.updated, "2026-11-27T01:00:00.000Z");
  assert.equal(JSON.stringify(response.body).includes("totalSales"), false);
  assert.ok(paths.includes("member-metrics-pending-2026-11.json"));
  assert.equal(paths.some((path) => /hapana/i.test(path)), false);
  if (previous === undefined) delete process.env.FRESHNESS_SECRET;
  else process.env.FRESHNESS_SECRET = previous;
});
