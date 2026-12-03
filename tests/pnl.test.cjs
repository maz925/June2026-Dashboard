const test = require("node:test");
const assert = require("node:assert/strict");
const logic = require("../pnl-logic.js");
const { handlePnlCostModel, ADMIN_EMAILS } = require("../api/pnl-cost-model.js");
const { isPnlAdmin } = require("../pnl-admin.js");

const EXAMPLE = {
  revenue: 1000,
  fixedCashWeekly: 400,
  depreciationWeekly: 100,
  variablePct: 0.2
};

function model(overrides = {}) {
  return {
    asAt: "2026-01-15",
    sourceNote: "Example only",
    sets: [
      {
        effectiveFrom: "2026-01-01",
        clubs: Object.fromEntries(logic.CLUBS.map((club) => [club, {
          fixedCashWeekly: 400,
          depreciationWeekly: 100,
          variablePct: 0.2
        }]))
      }
    ],
    ...overrides
  };
}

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

test("weekly profit and both breakevens use revenue, the variable share, cash costs and depreciation", () => {
  const result = logic.weekResult(EXAMPLE);
  assert.equal(result.variableCosts, 200);
  assert.equal(result.cashProfit, 400);
  assert.equal(result.netProfit, 300);
  assert.equal(result.cashBreakeven, 500);
  assert.equal(result.accountingBreakeven, 625);
  assert.equal(result.accountingGap, 375);
  assert.equal(result.status.label, "Profit");
});

test("status is loss, breakeven within 2 percent, or profit against accounting breakeven", () => {
  const breakeven = 625;
  assert.equal(logic.statusFor(breakeven * 0.97, breakeven).label, "Loss");
  assert.equal(logic.statusFor(breakeven * 0.98, breakeven).label, "Breakeven");
  assert.equal(logic.statusFor(breakeven, breakeven).label, "Breakeven");
  assert.equal(logic.statusFor(breakeven * 1.02, breakeven).label, "Breakeven");
  assert.equal(logic.statusFor(breakeven * 1.03, breakeven).label, "Profit");
  assert.equal(logic.statusFor(breakeven * 0.97, breakeven).level, "red");
  assert.equal(logic.statusFor(breakeven, breakeven).level, "amber");
  assert.equal(logic.statusFor(breakeven * 1.03, breakeven).level, "green");
});

test("a week uses the latest cost set on or before that week and ignores a future set", () => {
  const costs = {
    asAt: "2026-06-01",
    sets: [
      { effectiveFrom: "2026-01-01", clubs: { Bankstown: { fixedCashWeekly: 100, depreciationWeekly: 0, variablePct: 0.1 } } },
      { effectiveFrom: "2026-06-01", clubs: { Bankstown: { fixedCashWeekly: 250, depreciationWeekly: 0, variablePct: 0.1 } } }
    ]
  };
  assert.equal(logic.costsFor(costs, "Bankstown", "2026-05-31").fixedCashWeekly, 100);
  assert.equal(logic.costsFor(costs, "Bankstown", "2026-06-01").fixedCashWeekly, 250);
  assert.equal(logic.costsFor(costs, "Bankstown", "2025-12-28"), null);
});

test("all-clubs totals add each club's profit and each club's breakeven", () => {
  const first = logic.weekResult(EXAMPLE);
  const second = logic.weekResult({ revenue: 500, fixedCashWeekly: 400, depreciationWeekly: 100, variablePct: 0.2 });
  const total = logic.portfolioWeek([first, second]);
  assert.equal(total.revenue, 1500);
  assert.equal(total.netProfit, 200);
  assert.equal(total.accountingBreakeven, 1250);
  assert.equal(total.status.label, "Profit");
  const summary = logic.summarise([total, first]);
  assert.equal(summary.last.netProfit, 200);
  assert.equal(summary.four.weeks, 2);
  assert.equal(summary.four.netProfit, 500);
});

test("breakeven is compared with DD targets as a share of total-revenue breakeven", () => {
  const comparison = logic.targetComparison(1000, { floor: 250, target1: 500, target2: 750 });
  assert.equal(comparison.floorShare, 25);
  assert.equal(comparison.target1Share, 50);
  assert.equal(comparison.target2Share, 75);
});

test("validation accepts a complete example and rejects a variable share of 1", () => {
  const valid = logic.validateCostModel(model());
  assert.equal(valid.ok, true);
  assert.equal(valid.model.sets[0].clubs.Woolooware.variablePct, 0.2);
  const invalid = logic.validateCostModel(model({
    sets: [{
      effectiveFrom: "2026-01-01",
      clubs: Object.fromEntries(logic.CLUBS.map((club) => [club, {
        fixedCashWeekly: 1,
        depreciationWeekly: 1,
        variablePct: club === "580G" ? 1 : 0.1
      }]))
    }]
  }));
  assert.equal(invalid.ok, false);
  assert.match(invalid.errors[0], /580G variablePct/);
});

function exampleLines() {
  return [
    { section: "cogs", label: "Product cost", type: "variable", pct: 0.25 },
    { section: "opex", label: "Rent", type: "fixed", weekly: 50 },
    { section: "opex", label: "Wages", type: "fixed", weekly: 30 },
    { section: "depreciation", label: "Fit-out", type: "fixed", weekly: 20 }
  ];
}

function exampleCosts(lines) {
  return {
    fixedCashWeekly: 80,
    depreciationWeekly: 20,
    variablePct: 0.25,
    ...(lines ? { lines } : {})
  };
}

test("a statement without lines uses variable costs, fixed operating costs and depreciation", () => {
  const period = logic.clubPeriod(exampleCosts(), [
    { dd: 400, pos: 100 },
    { dd: 400, pos: 100 }
  ]);
  const table = logic.statementTable(period);
  const row = (label) => table.find((item) => item.label === label);
  assert.equal(row("Membership (DD)").amount, 800);
  assert.equal(row("Merchandise & POS").amount, 200);
  assert.equal(row("Total revenue").amount, 1000);
  assert.equal(row("Variable costs").amount, 250);
  assert.equal(row("Fixed operating costs").amount, 160);
  assert.equal(row("Depreciation").amount, 40);
  assert.equal(row("Gross profit").amount, 750);
  assert.equal(row("Gross profit").pct, 75);
  assert.equal(row("EBITDA / cash profit").amount, 590);
  assert.equal(row("Net profit / (loss)").amount, 550);
  assert.equal(row("Net profit / (loss)").pct, 55);
  assert.equal(row("Breakeven revenue").amount, 266.67);
  assert.equal(row("Actual minus breakeven").amount, 733.33);
});

test("detailed lines scale variable costs by period revenue and fixed costs by the week count", () => {
  const period = logic.clubPeriod(exampleCosts(exampleLines()), [
    { dd: 400, pos: 100 },
    { dd: 400, pos: 100 }
  ]);
  const table = logic.statementTable(period);
  const row = (label) => table.find((item) => item.label === label);
  assert.equal(row("Product cost").amount, 250);
  assert.equal(row("Rent").amount, 100);
  assert.equal(row("Wages").amount, 60);
  assert.equal(row("Total cost of sales").amount, 250);
  assert.equal(row("Total operating expenses").amount, 160);
  assert.equal(row("Net profit / (loss)").amount, 550);
});

test("zero depreciation hides that section and uses cash breakeven", () => {
  const period = logic.clubPeriod({
    fixedCashWeekly: 80,
    depreciationWeekly: 0,
    variablePct: 0.25
  }, [
    { dd: 400, pos: 100 },
    { dd: 400, pos: 100 }
  ]);
  const table = logic.statementTable(period);
  const labels = table.map((row) => row.label);
  assert.equal(labels.includes("Depreciation"), false);
  assert.equal(labels.includes("Less: depreciation"), false);
  assert.equal(labels.includes("Net profit / (loss)"), false);
  const operating = table.find((row) => row.label === "Net operating profit");
  assert.equal(table.some((row) => row.label === "EBITDA / cash profit"), false);
  assert.equal(operating.amount, 590);
  assert.equal(table.find((row) => row.label === "Breakeven revenue").amount, 213.33);
});

test("a supplied depreciation line is still shown", () => {
  const table = logic.statementTable(logic.clubPeriod(exampleCosts(exampleLines()), [{ dd: 400, pos: 100 }]));
  assert.equal(table.some((row) => row.label === "Fit-out"), true);
  assert.equal(table.some((row) => row.label === "Net profit / (loss)"), true);
});

test("all-clubs statement adds each club's lines and each club's breakeven", () => {
  const weeks = [{ dd: 400, pos: 100 }];
  const combined = logic.combinePeriods([
    logic.clubPeriod(exampleCosts(exampleLines()), weeks),
    logic.clubPeriod(exampleCosts(exampleLines()), weeks)
  ]);
  const table = logic.statementTable(combined);
  const row = (label) => table.find((item) => item.label === label);
  assert.equal(combined.weekCount, 1);
  assert.equal(row("Total revenue").amount, 1000);
  assert.equal(row("Rent").amount, 100);
  assert.equal(row("Breakeven revenue").amount, 266.66);
});

test("line totals must reconcile to the weekly cost fields", () => {
  const base = {
    fixedCashWeekly: 80,
    depreciationWeekly: 20,
    variablePct: 0.25
  };
  const valid = logic.validateCostModel({
    asAt: "2026-01-15",
    sets: [{
      effectiveFrom: "2026-01-01",
      clubs: Object.fromEntries(logic.CLUBS.map((club) => [club, { ...base, lines: exampleLines() }]))
    }]
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.model.sets[0].clubs.Bankstown.lines.length, 4);

  const brokenFixed = logic.validateCostModel({
    asAt: "2026-01-15",
    sets: [{
      effectiveFrom: "2026-01-01",
      clubs: Object.fromEntries(logic.CLUBS.map((club) => [club, {
        ...base,
        lines: exampleLines().map((line) => line.label === "Rent" ? { ...line, weekly: 10 } : line)
      }]))
    }]
  });
  assert.equal(brokenFixed.ok, false);
  assert.match(brokenFixed.errors[0], /fixed lines must sum/);

  const brokenPct = logic.validateCostModel({
    asAt: "2026-01-15",
    sets: [{
      effectiveFrom: "2026-01-01",
      clubs: Object.fromEntries(logic.CLUBS.map((club) => [club, {
        ...base,
        lines: exampleLines().map((line) => line.type === "variable" ? { ...line, pct: 0.1 } : line)
      }]))
    }]
  });
  assert.equal(brokenPct.ok, false);
  assert.match(brokenPct.errors[0], /variable lines must sum/);

  const longLabel = exampleLines();
  longLabel[0] = { ...longLabel[0], label: "x".repeat(41) };
  const brokenLabel = logic.validateCostModel({
    asAt: "2026-01-15",
    sets: [{
      effectiveFrom: "2026-01-01",
      clubs: Object.fromEntries(logic.CLUBS.map((club) => [club, { ...base, lines: longLabel }]))
    }]
  });
  assert.equal(brokenLabel.ok, false);
  assert.match(brokenLabel.errors[0], /1 to 40 characters/);
});

test("chart scales use a tight revenue domain and a zero-anchored profit domain", () => {
  const revenue = logic.chartDomain([18000, 19000, 20000, 17778], { anchorZero: false, padRatio: 0.1 });
  assert.ok(revenue.min > 0);
  assert.ok(revenue.min < 17778);
  assert.ok(revenue.max > 20000);
  assert.equal(revenue.breaksAxis, true);
  assert.ok(revenue.ticks.every((tick) => Math.abs(tick / revenue.step - Math.round(tick / revenue.step)) < 0.001));
  const profit = logic.chartDomain([1100, -700, 2000], { anchorZero: true, padRatio: 0.1 });
  assert.ok(profit.min < -700);
  assert.ok(profit.max > 2000);
  assert.ok(profit.ticks.some((tick) => tick === 0));
});

test("the weeks control maps to one period for every part of the page", () => {
  assert.equal(logic.normaliseWeekFilter("week"), "week");
  assert.equal(logic.normaliseWeekFilter("4"), "4");
  assert.equal(logic.normaliseWeekFilter("12"), "12");
  assert.equal(logic.normaliseWeekFilter("26"), "26");
  assert.equal(logic.normaliseWeekFilter("fytd"), "fytd");
  assert.equal(logic.normaliseWeekFilter("all"), "all");
  assert.equal(logic.normaliseWeekFilter("nope"), "12");
  const weeks = ["2026-06-28", "2026-07-05", "2026-07-12", "2026-07-19", "2026-07-26"];
  assert.deepEqual(logic.periodWeekEndings(weeks, logic.normaliseWeekFilter("week")), ["2026-07-26"]);
  assert.deepEqual(logic.periodWeekEndings(weeks, logic.normaliseWeekFilter("4")), ["2026-07-26", "2026-07-19", "2026-07-12", "2026-07-05"]);
  assert.deepEqual(logic.periodWeekEndings(weeks, "fytd"), ["2026-07-26", "2026-07-19", "2026-07-12", "2026-07-05"]);
  assert.equal(logic.periodWeekEndings(weeks, "all").length, 5);
  assert.equal(logic.periodWeekEndings(weeks, "26").length, 5);
});

test("financial year to date starts on 1 July", () => {
  assert.equal(logic.financialYearStart("2026-11-22"), "2026-07-01");
  assert.equal(logic.financialYearStart("2026-06-28"), "2025-07-01");
  assert.deepEqual(logic.periodWeekEndings(["2026-06-28", "2026-07-05", "2026-11-22"], "fytd"), ["2026-11-22", "2026-07-05"]);
  assert.deepEqual(logic.periodWeekEndings(["2026-11-22", "2026-11-15", "2026-11-08"], "week"), ["2026-11-22"]);
});

test("reading the cost model requires sign-in and a missing model stays empty", async () => {
  const denied = response();
  await handlePnlCostModel({ method: "GET", headers: {} }, denied, {
    authoriseRead: async (request, res) => {
      res.status(401).json({ error: "Sign in required" });
      return false;
    }
  });
  assert.equal(denied.statusCode, 401);

  const empty = response();
  await handlePnlCostModel({ method: "GET", headers: {} }, empty, {
    authoriseRead: async () => true,
    get: async () => null
  });
  assert.equal(empty.body.loaded, false);
  assert.deepEqual(empty.body.sets, []);
  assert.equal(empty.headers["Cache-Control"], "private, no-store");
});

test("both P&L admin addresses match regardless of case", () => {
  assert.deepEqual(ADMIN_EMAILS, [
    "maz.hagemrad@ufcgym.com.au",
    "maz@pp5holdings.com.au"
  ]);
  assert.equal(isPnlAdmin("Maz.Hagemrad@UFCGYM.com.au"), true);
  assert.equal(isPnlAdmin("  maz@pp5holdings.com.au "), true);
  assert.equal(isPnlAdmin("someoneelse@example.com"), false);
});

test("only the P&L admin can store a cost model, and the acknowledgement omits the figures", async () => {
  const previousClient = process.env.GOOGLE_CLIENT_ID;
  process.env.GOOGLE_CLIENT_ID = "test-client";
  try {
  const forbidden = response();
  await handlePnlCostModel({
    method: "POST",
    headers: { authorization: "Bearer token" },
    body: model()
  }, forbidden, {
    verify: async () => ({ email: "someoneelse@example.com" })
  });
  assert.equal(forbidden.statusCode, 403);

  let stored = "";
  const saved = response();
  await handlePnlCostModel({
    method: "POST",
    headers: { authorization: "Bearer token" },
    body: model()
  }, saved, {
    verify: async () => ({ email: ADMIN_EMAILS[0] }),
    put: async (pathname, text) => {
      stored = text;
      assert.equal(pathname, "pnl-cost-model.json");
    }
  });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.body.stored, true);
  assert.equal(saved.body.asAt, "2026-01-15");
  assert.equal(Object.hasOwn(saved.body, "sets"), true);
  assert.equal(JSON.stringify(saved.body).includes("400"), false);
  assert.equal(JSON.parse(stored).sets[0].clubs.Bankstown.fixedCashWeekly, 400);
  } finally {
    if (previousClient == null) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = previousClient;
  }
});
