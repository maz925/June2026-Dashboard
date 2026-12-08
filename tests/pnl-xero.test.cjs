const test = require("node:test");
const assert = require("node:assert/strict");
const operating = require("../pnl-operating.js");
const { handlePnlXero, STORAGE_PATH, XERO_CLUBS, XERO_SCOPES } = require("../api/pnl-xero.js");

const NOW = new Date("2026-12-03T06:00:00.000Z");

function response() {
  return {
    statusCode: 200,
    body: null,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    end() { return this; }
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body
  };
}

function report() {
  return {
    Reports: [{
      Rows: [
        { RowType: "Section", Title: "Income", Rows: [{ RowType: "Row", Cells: [{ Value: "Sales" }, { Value: "999.00" }] }] },
        { RowType: "Section", Title: "Plus Other Income", Rows: [{ RowType: "Row", Cells: [{ Value: "Coach recharge" }, { Value: "3.00" }] }] },
        {
          RowType: "Section",
          Title: "Less Operating Expenses",
          Rows: [
            { RowType: "Row", Cells: [{ Value: "Wages" }, { Value: "80.00" }] },
            { RowType: "Row", Cells: [{ Value: "Workers Compensation" }, { Value: "2.00" }] },
            { RowType: "Row", Cells: [{ Value: "Rent" }, { Value: "50.00" }] },
            { RowType: "Row", Cells: [{ Value: "Freight" }, { Value: "4.00" }] },
            { RowType: "Row", Cells: [{ Value: "Bank fees" }, { Value: "1.00" }] }
          ]
        }
      ]
    }]
  };
}

test("reading stored Xero data requires sign-in and does not call Xero", async () => {
  let called = false;
  const denied = response();
  await handlePnlXero({ method: "GET", url: "/api/pnl-xero?stored=1", headers: {} }, denied, {
    authoriseRead: async (request, res) => {
      res.status(401).json({ error: "Sign in required" });
      return false;
    },
    fetch: async () => { called = true; return jsonResponse({}); }
  });
  assert.equal(denied.statusCode, 401);
  assert.equal(called, false);

  const ok = response();
  await handlePnlXero({ method: "GET", url: "/api/pnl-xero?stored=1", headers: {} }, ok, {
    authoriseRead: async () => true,
    get: async () => ({ clubs: { Bankstown: { payRuns: [], weeks: {} } }, updated: "2026-12-03T06:00:00.000Z" }),
    fetch: async () => { called = true; return jsonResponse({}); }
  });
  assert.equal(ok.statusCode, 200);
  assert.equal(ok.body.clubs.Bankstown.payRuns.length, 0);
  assert.equal(called, false);
  assert.equal(ok.headers["Cache-Control"], "private, no-store");
});

test("a pull is refused without authorisation and does not call Xero", async () => {
  let called = false;
  const denied = response();
  await handlePnlXero({ method: "POST", url: "/api/pnl-xero", headers: {} }, denied, {
    authoriseMutation: async (request, res) => {
      res.status(401).json({ error: "Sign in required" });
      return false;
    },
    fetch: async () => { called = true; return jsonResponse({}); },
    now: NOW
  });
  assert.equal(denied.statusCode, 401);
  assert.equal(called, false);
});

test("the Thursday pull stores pay runs and classified P&L lines without returning amounts", async () => {
  const previous = {};
  for (const entry of XERO_CLUBS) {
    previous[`XERO_${entry.env}_CLIENT_ID`] = process.env[`XERO_${entry.env}_CLIENT_ID`];
    previous[`XERO_${entry.env}_CLIENT_SECRET`] = process.env[`XERO_${entry.env}_CLIENT_SECRET`];
    delete process.env[`XERO_${entry.env}_CLIENT_ID`];
    delete process.env[`XERO_${entry.env}_CLIENT_SECRET`];
  }
  process.env.XERO_BANKSTOWN_CLIENT_ID = "test-client";
  process.env.XERO_BANKSTOWN_CLIENT_SECRET = "test-secret";
  const week = operating.latestCompletedWeek(NOW);
  const urls = [];
  let stored = "";
  try {
    const saved = response();
    await handlePnlXero({ method: "GET", url: "/api/pnl-xero", headers: {} }, saved, {
      authoriseMutation: async () => true,
      now: NOW,
      get: async () => null,
      put: async (pathname, text, options) => {
        stored = text;
        assert.equal(pathname, STORAGE_PATH);
        assert.equal(options.access, "private");
      },
      fetch: async (url, options = {}) => {
        urls.push(String(url));
        if (String(url).includes("identity.xero.com")) {
          assert.equal(String(options.headers.Authorization).startsWith("Basic "), true);
          const body = decodeURIComponent(options.body);
          assert.equal(body.includes("grant_type=client_credentials"), true);
          assert.match(body, /scope=accounting\.reports\.profitandloss\.read payroll\.payruns\.read payroll\.payslip\.read/);
          assert.equal(body.includes("accounting.reports.read"), false);
          assert.equal(XERO_SCOPES, "accounting.reports.profitandloss.read payroll.payruns.read payroll.payslip.read");
          return jsonResponse({ access_token: "token-1" });
        }
        if (String(url).includes("/connections")) return jsonResponse([{ tenantId: "tenant-1" }]);
        if (String(url).includes("/PayRuns/run-1")) {
          return jsonResponse({
            PayRuns: [{
              PayRunID: "run-1",
              PayRunStatus: "POSTED",
              PayRunPeriodStartDate: week.dateFrom,
              PayRunPeriodEndDate: week.dateTo,
              Payslips: [{ Wages: 80, Super: 8 }]
            }]
          });
        }
        if (String(url).includes("/PayRuns")) {
          return jsonResponse({
            PayRuns: [{
              PayRunID: "run-1",
              PayRunStatus: "POSTED",
              PayRunPeriodStartDate: week.dateFrom,
              PayRunPeriodEndDate: week.dateTo,
              Payslips: [{ PayslipID: "slip-1" }]
            }, {
              PayRunID: "draft-1",
              PayRunStatus: "DRAFT",
              PayRunPeriodStartDate: week.dateFrom,
              PayRunPeriodEndDate: week.dateTo,
              Payslips: [{ Wages: 70, Super: 7 }]
            }]
          });
        }
        if (String(url).includes("ProfitAndLoss")) return jsonResponse(report());
        throw new Error(`Unexpected URL ${url}`);
      }
    });
    assert.equal(saved.statusCode, 207);
    const bodyText = JSON.stringify(saved.body);
    assert.equal(bodyText.includes("\"wages\""), false);
    assert.equal(bodyText.includes("Bank fees"), false);
    assert.equal(bodyText.includes("999"), false);
    assert.equal(bodyText.includes("test-secret"), false);
    assert.match(saved.body.failures.find((failure) => failure.club === "580G").error, /XERO_580G_CLIENT_ID/);
    assert.equal(saved.body.stored, true);
    assert.equal(saved.body.weeksRequested, 1);
    assert.equal(saved.body.payRuns, 1);
    assert.equal(saved.body.failures.length, 3);
    const blob = JSON.parse(stored);
    assert.equal(blob.clubs.Bankstown.payRuns.length, 1);
    assert.equal(blob.clubs.Bankstown.payRuns[0].wages, 80);
    assert.equal(blob.clubs.Bankstown.payRuns[0].super, 8);
    assert.equal(blob.clubs.Bankstown.weeks[week.weekEnding].workersComp, 2);
    assert.deepEqual(blob.clubs.Bankstown.weeks[week.weekEnding].otherOpex, [{ name: "Bank fees", amount: 1 }]);
    assert.deepEqual(blob.clubs.Bankstown.weeks[week.weekEnding].otherIncome, [{ name: "Coach recharge", amount: 3 }]);
    assert.equal(stored.includes("test-secret"), false);
    assert.equal(stored.includes("999"), false);
    assert.ok(urls.some((url) => url.includes("ProfitAndLoss") && url.includes(week.dateFrom)));
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
