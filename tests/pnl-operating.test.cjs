const test = require("node:test");
const assert = require("node:assert/strict");
const logic = require("../pnl-logic.js");
const operating = require("../pnl-operating.js");
const { handlePnlCostModel, ADMIN_EMAILS } = require("../api/pnl-cost-model.js");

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

function costModel() {
  return {
    asAt: "2026-01-15",
    sourceNote: "Example only",
    sets: [{
      effectiveFrom: "2026-01-01",
      clubs: Object.fromEntries(logic.CLUBS.map((club) => [club, {
        fixedCashWeekly: 4,
        depreciationWeekly: 1,
        variablePct: 0.2
      }]))
    }]
  };
}

function week(weekEnding, overrides = {}) {
  return {
    weekEnding,
    dateFrom: operating.addDays(weekEnding, -6),
    dateTo: weekEnding,
    dd: 0,
    pos: 0,
    ...overrides
  };
}

test("owner GST defaults are ex GST for every club's rent, GST-free royalty, and inc GST otherwise", () => {
  assert.deepEqual(operating.CLUBS, logic.CLUBS);
  assert.equal(operating.defaultGst("rent"), "ex");
  assert.equal(operating.defaultGst("royalty"), "free");
  operating.LINE_DEFS.filter((line) => line.key !== "rent" && line.key !== "royalty").forEach((line) => {
    assert.equal(line.gst, "inc", line.key);
  });

  const validated = operating.validateOperating({
    audPerUsd: 2,
    clubs: {
      Woolooware: {
        lines: {
          rent: { amount: 11, frequency: "weekly" },
          royalty: { amount: 5, frequency: "weekly", gst: "inc" },
          cleaning: { amount: 11, frequency: "weekly" }
        }
      },
      Bankstown: { lines: { rent: { amount: 11, frequency: "weekly" } } },
      "580G": { lines: { rent: { amount: 11, frequency: "monthly" } } }
    }
  });
  assert.equal(validated.ok, true);
  for (const club of operating.CLUBS) {
    assert.equal(validated.operating.clubs[club].lines.rent.gst, "ex");
    assert.equal(validated.operating.clubs[club].lines.royalty.gst, "free");
    assert.equal(validated.operating.clubs[club].lines.cleaning.gst, "inc");
    assert.equal(validated.operating.clubs[club].lines.bookkeeping.frequency, "weekly");
    assert.equal(validated.operating.clubs[club].lines.accounting.frequency, "monthly");
    assert.equal(validated.operating.clubs[club].lines.electricity.frequency, "monthly");
  }
  assert.equal(validated.operating.clubs.Woolooware.lines.royalty.frequency, "weekly");
  assert.equal(validated.operating.clubs.Bankstown.lines.royalty.frequency, "monthly");
  assert.equal(validated.operating.clubs.Woolooware.lines.royalty.currency, "USD");
});

test("an explicit GST override is kept, and a blank operating object stays valid", () => {
  const overridden = operating.validateOperating({
    clubs: { Bankstown: { lines: { cleaning: { amount: 4, frequency: "weekly", gst: "ex" } } } }
  });
  assert.equal(overridden.ok, true);
  assert.equal(overridden.operating.clubs.Bankstown.lines.cleaning.gst, "ex");
  assert.equal(overridden.operating.clubs.Bankstown.lines.royalty.frequency, "monthly");
  assert.equal(overridden.operating.clubs.Bankstown.lines.electricity.frequency, "monthly");
  assert.equal(overridden.operating.audPerUsd, 0);
  const empty = operating.validateOperating({});
  assert.equal(empty.ok, true);
  assert.equal(empty.operating.clubs["Wetherill Park"].lines.insurance.gst, "inc");
});

test("royalty without a rate is rejected and the error does not echo the amount", () => {
  const invalid = operating.validateOperating({
    clubs: { Bankstown: { lines: { royalty: { amount: 5, frequency: "weekly" } } } }
  });
  assert.equal(invalid.ok, false);
  assert.match(invalid.errors[0], /audPerUsd/);
  assert.equal(invalid.errors.join(" ").includes("5"), false);
});

test("weekly statement converts GST, USD royalty, consulting, and frequency", () => {
  const validated = operating.validateOperating({
    audPerUsd: 2,
    clubs: {
      Bankstown: {
        lines: {
          rent: { amount: 11, frequency: "weekly" },
          royalty: { amount: 5, frequency: "weekly" },
          cleaning: { amount: 11, frequency: "weekly" },
          consulting: { amount: 11, frequency: "weekly", percentOfRevenue: 0.1 },
          accounting: { amount: 52, frequency: "monthly", gst: "ex" }
        },
        subscriptions: [{ label: "Example tool", amount: 11, frequency: "weekly" }]
      }
    },
    recharges: [{
      label: "Club manager",
      fromClub: "Bankstown",
      toClub: "580G",
      amount: 11,
      frequency: "weekly"
    }]
  });
  const period = operating.buildClubPeriod({
    club: "Bankstown",
    operating: validated.operating,
    weeks: [week("2026-01-11", { dd: 100, pos: 10 })],
    xeroClub: {
      payRuns: [{
        payRunId: "run-1",
        status: "POSTED",
        startDate: "2026-01-05",
        endDate: "2026-01-11",
        wages: 80,
        super: 8
      }, {
        payRunId: "draft-1",
        status: "DRAFT",
        startDate: "2026-01-05",
        endDate: "2026-01-11",
        wages: 999,
        super: 99
      }],
      weeks: {
        "2026-01-11": {
          workersComp: 2,
          otherOpex: [{ name: "Bank fees", amount: 1 }],
          otherIncome: [{ name: "Coach recharge", amount: 3 }]
        }
      }
    },
    view: "weekly"
  });
  const row = (label) => period.lines.find((line) => line.label === label);
  assert.equal(period.revenue, 110);
  assert.equal(row("Rent").amount, 11);
  assert.equal(row("Royalty").amount, 10);
  assert.equal(row("Cleaning").amount, 10);
  assert.equal(row("Example tool").amount, 10);
  assert.equal(row("Consulting fee").amount, 21);
  assert.equal(row("Accounting").amount, 12);
  assert.equal(row("Wages").amount, 80);
  assert.equal(row("Superannuation").amount, 8);
  assert.equal(row("Workers compensation").amount, 2);
  assert.equal(row("Club manager").amount, -10);
  assert.equal(row("Bank fees").amount, 1);
  assert.equal(period.labourBooked, 90);
  assert.equal(period.labourAdjusted, 80);
  assert.equal(period.labourBookedPct, 81.8);
  assert.equal(period.labourAdjustedPct, 72.7);
  assert.equal(period.netOperatingProfit, 110 - (11 + 10 + 10 + 10 + 21 + 12 + 90 - 10 + 1));
  assert.equal(period.otherIncome[0].label, "Coach recharge");
  assert.equal(period.otherIncome[0].amount, 3);
  assert.equal(period.netAfterOtherIncome, period.netOperatingProfit + 3);
  const table = operating.statementRows(period);
  assert.equal(table.find((line) => line.label === "Other (POS)").amount, 10);
  assert.equal(table.find((line) => line.label === "Net operating profit").amount, period.netOperatingProfit);
  assert.equal(table.find((line) => line.label === "Labour % of revenue, as booked").pct, 81.8);
  assert.ok(table.findIndex((line) => line.label === "Net operating profit") < table.findIndex((line) => line.label === "Coach recharge"));
});

test("consulting ignores Xero other income and Xero wages are not divided", () => {
  const validated = operating.validateOperating({
    clubs: {
      Bankstown: {
        lines: { consulting: { amount: 0, frequency: "weekly", percentOfRevenue: 0.1, gst: "inc" } }
      }
    }
  });
  const period = operating.buildClubPeriod({
    club: "Bankstown",
    operating: validated.operating,
    weeks: [week("2026-01-11", { dd: 100, pos: 0 })],
    xeroClub: {
      payRuns: [{ payRunId: "run-1", status: "POSTED", startDate: "2026-01-05", endDate: "2026-01-11", wages: 80, super: 0 }],
      weeks: { "2026-01-11": { workersComp: 0, otherOpex: [], otherIncome: [{ name: "Coach recharge", amount: 50 }] } }
    },
    view: "weekly"
  });
  assert.equal(period.lines.find((line) => line.label === "Consulting fee").amount, 10);
  assert.equal(period.lines.find((line) => line.label === "Wages").amount, 80);
});

test("a posted pay run is split by day across Mon-Sun weeks and a draft is ignored", () => {
  const days = operating.allocatePayRun({
    payRunId: "run-2",
    status: "POSTED",
    startDate: "2026-01-05",
    endDate: "2026-01-18",
    wages: 140,
    super: 14
  });
  assert.equal(days.length, 14);
  const first = days.filter((day) => day.weekEnding === "2026-01-11");
  const second = days.filter((day) => day.weekEnding === "2026-01-18");
  assert.equal(first.length, 7);
  assert.equal(second.length, 7);
  assert.equal(operating.round2(first.reduce((sum, day) => sum + day.wages, 0)), 70);
  assert.equal(operating.round2(first.reduce((sum, day) => sum + day.super, 0)), 7);
  assert.equal(operating.allocatePayRun({
    payRunId: "draft",
    status: "DRAFT",
    startDate: "2026-01-05",
    endDate: "2026-01-11",
    wages: 140,
    super: 14
  }).length, 0);
});

test("recharges move labour between clubs and net to zero for all clubs", () => {
  const validated = operating.validateOperating({
    recharges: [{ label: "Club manager", fromClub: "Bankstown", toClub: "580G", amount: 11, frequency: "weekly", gst: "inc" }]
  });
  const shared = {
    operating: validated.operating,
    weeks: [week("2026-01-11", { dd: 100, pos: 0 })],
    xeroClub: {
      payRuns: [{
        payRunId: "run-1",
        status: "POSTED",
        startDate: "2026-01-05",
        endDate: "2026-01-11",
        wages: 0,
        super: 0
      }],
      weeks: { "2026-01-11": { workersComp: 0, otherOpex: [], otherIncome: [] } }
    },
    view: "weekly"
  };
  const from = operating.buildClubPeriod({ ...shared, club: "Bankstown" });
  const to = operating.buildClubPeriod({ ...shared, club: "580G" });
  assert.equal(from.labourAdjusted, -10);
  assert.equal(to.labourAdjusted, 10);
  assert.equal(from.labourBookedPct, 0);
  assert.equal(from.labourAdjustedPct, -10);
  const total = operating.combinePeriods([from, to]);
  assert.equal(total.club, "All clubs");
  assert.equal(total.labourBooked, 0);
  assert.equal(total.labourAdjusted, 0);
  assert.equal(total.labourAdjustedPct, 0);
  assert.equal(total.lines.some((line) => line.section === "recharge"), false);
});

test("monthly revenue day-prorates a crossing week and keeps a week that sits inside the month", () => {
  const validated = operating.validateOperating({
    clubs: { Bankstown: { lines: { rent: { amount: 12, frequency: "weekly", gst: "ex" } } } }
  });
  const crossing = week("2026-02-01", { dd: 70, pos: 0 });
  const inside = week("2026-02-08", { dd: 28, pos: 0 });
  const january = operating.buildClubPeriod({
    club: "Bankstown",
    operating: validated.operating,
    weeks: [crossing],
    xeroClub: null,
    view: "monthly",
    month: "2026-01"
  });
  const februaryInside = operating.buildClubPeriod({
    club: "Bankstown",
    operating: validated.operating,
    weeks: [inside],
    xeroClub: null,
    view: "monthly",
    month: "2026-02"
  });
  assert.equal(january.membership, 60);
  assert.equal(january.includedDays, 6);
  assert.equal(februaryInside.membership, 28);
  assert.equal(februaryInside.includedDays, 7);
  assert.equal(februaryInside.lines.find((line) => line.label === "Rent").amount, 13);
  assert.equal(operating.weekShare(inside, "2026-02").share, 1);
  const both = operating.buildClubPeriod({
    club: "Bankstown",
    operating: validated.operating,
    weeks: [crossing, inside],
    xeroClub: null,
    view: "monthly",
    month: "all"
  });
  assert.equal(both.club, "Bankstown");
  assert.ok(both.revenue > january.revenue);
});

test("Xero account classification keeps other opex, drops replaced and excluded accounts, and holds other income", () => {
  const cases = [
    ["Income", "Sales", "ignore"],
    ["Plus Other Income", "Coach recharge", "otherIncome"],
    ["Less Operating Expenses", "Wages", "exclude"],
    ["Less Operating Expenses", "Superannuation", "exclude"],
    ["Less Operating Expenses", "Workers Compensation", "workersComp"],
    ["Less Operating Expenses", "WorkCover", "workersComp"],
    ["Less Operating Expenses", "Rent", "exclude"],
    ["Less Operating Expenses", "Royalty", "exclude"],
    ["Less Operating Expenses", "Subscriptions", "exclude"],
    ["Less Operating Expenses", "Insurance", "exclude"],
    ["Less Operating Expenses", "Consulting", "exclude"],
    ["Less Operating Expenses", "Marketing", "exclude"],
    ["Less Operating Expenses", "Advertising", "exclude"],
    ["Less Operating Expenses", "Cleaning", "exclude"],
    ["Less Operating Expenses", "Bookkeeping", "exclude"],
    ["Less Operating Expenses", "Accounting", "exclude"],
    ["Less Operating Expenses", "Electricity", "exclude"],
    ["Less Operating Expenses", "Power", "exclude"],
    ["Less Operating Expenses", "Freight", "exclude"],
    ["Less Operating Expenses", "Courier", "exclude"],
    ["Less Operating Expenses", "Repairs & Maintenance", "exclude"],
    ["Less Operating Expenses", "Travel", "exclude"],
    ["Less Operating Expenses", "Legal fees", "exclude"],
    ["Less Operating Expenses", "Interest", "exclude"],
    ["Less Operating Expenses", "Depreciation", "exclude"],
    ["Less Operating Expenses", "Equipment Hire", "exclude"],
    ["Less Operating Expenses", "Motor Vehicle", "exclude"],
    ["Less Operating Expenses", "Tools & Equipment", "exclude"],
    ["Less Operating Expenses", "Income Tax", "exclude"],
    ["Less Operating Expenses", "Bank fees", "otherOpex"],
    ["Less Cost of Sales", "Stationery", "otherOpex"]
  ];
  const rows = cases.map(([title, name]) => ({
    RowType: "Section",
    Title: title,
    Rows: [{ RowType: "Row", Cells: [{ Value: name }, { Value: "1.00" }] }]
  }));
  const parsed = operating.parseProfitAndLoss({ Reports: [{ Rows: rows }] });
  cases.forEach(([, name, bucket], index) => {
    assert.equal(operating.classifyAccount(parsed[index]).bucket, bucket, name);
  });
  const slice = operating.sliceProfitAndLoss({
    Reports: [{
      Rows: [
        { RowType: "Section", Title: "Income", Rows: [{ RowType: "Row", Cells: [{ Value: "Sales" }, { Value: "999.00" }] }] },
        { RowType: "Section", Title: "Plus Other Income", Rows: [{ RowType: "Row", Cells: [{ Value: "Coach recharge" }, { Value: "3.00" }] }] },
        { RowType: "Section", Title: "Less Operating Expenses", Rows: [
          { RowType: "Row", Cells: [{ Value: "Wages" }, { Value: "80.00" }] },
          { RowType: "Row", Cells: [{ Value: "Workers Compensation" }, { Value: "2.00" }] },
          { RowType: "Row", Cells: [{ Value: "Rent" }, { Value: "50.00" }] },
          { RowType: "Row", Cells: [{ Value: "Freight" }, { Value: "4.00" }] },
          { RowType: "SummaryRow", Cells: [{ Value: "Total" }, { Value: "136.00" }] },
          { RowType: "Row", Cells: [{ Value: "Bank fees" }, { Value: "1.00" }] }
        ] }
      ]
    }]
  });
  assert.equal(slice.workersComp, 2);
  assert.deepEqual(slice.otherOpex, [{ name: "Bank fees", amount: 1 }]);
  assert.deepEqual(slice.otherIncome, [{ name: "Coach recharge", amount: 3 }]);
});

test("untitled profit totals are left out, subscriptions replace computer and IT, and electricity replaces utilities but not water", () => {
  const report = {
    Reports: [{
      Rows: [
        {
          RowType: "Section",
          Title: "",
          Rows: [
            { RowType: "Row", Cells: [{ Value: "Gross Profit" }, { Value: "1.00" }] },
            { RowType: "SummaryRow", Cells: [{ Value: "Net Profit" }, { Value: "1.00" }] },
            { RowType: "Row", Cells: [{ Value: "Sundry" }, { Value: "1.00" }] }
          ]
        },
        {
          RowType: "Section",
          Title: "Less Operating Expenses",
          Rows: [
            { RowType: "Row", Cells: [{ Value: "Gross Profit" }, { Value: "1.00" }] },
            { RowType: "Row", Cells: [{ Value: "Net Profit" }, { Value: "1.00" }] },
            { RowType: "Row", Cells: [{ Value: "Computer/IT Expense" }, { Value: "1.00" }] },
            { RowType: "Row", Cells: [{ Value: "Computer/IT Expenses" }, { Value: "1.00" }] },
            { RowType: "Row", Cells: [{ Value: "Telephone & Internet" }, { Value: "1.00" }] },
            { RowType: "Row", Cells: [{ Value: "Utilities" }, { Value: "1.00" }] },
            { RowType: "Row", Cells: [{ Value: "Water Expense" }, { Value: "1.00" }] }
          ]
        }
      ]
    }]
  };
  const slice = operating.sliceProfitAndLoss(report);
  const names = slice.otherOpex.map((line) => line.name).concat(slice.otherIncome.map((line) => line.name));
  assert.deepEqual(slice.otherOpex.map((line) => line.name), ["Water Expense"]);
  assert.equal(names.includes("Gross Profit"), false);
  assert.equal(names.includes("Net Profit"), false);
  assert.equal(names.includes("Sundry"), false);
  ["Computer/IT Expense", "Computer/IT Expenses", "Telephone & Internet", "Utilities"].forEach((name) => {
    assert.equal(operating.classifyAccount({ sectionKind: "expense", name }).bucket, "exclude", name);
  });
  assert.equal(operating.classifyAccount({ sectionKind: "expense", name: "Water Expense" }).bucket, "otherOpex");
  assert.equal(operating.classifyAccount({ sectionKind: "unknown", name: "Sundry" }).bucket, "ignore");
  assert.equal(operating.classifyAccount({ sectionKind: "expense", name: "Professional Fees" }).bucket, "exclude");
  assert.equal(operating.classifyAccount({ sectionKind: "expense", name: "Professional Fee" }).bucket, "exclude");
  assert.equal(operating.classifyAccount({ sectionKind: "expense", name: "Personal Trainers" }).bucket, "personalTrainers");
  assert.equal(operating.classifyAccount({ sectionKind: "expense", name: "Personal Trainer" }).bucket, "personalTrainers");
});

test("personal trainers is its own line and stays out of labour and other operating expenses", () => {
  const validated = operating.validateOperating({});
  const report = {
    Reports: [{
      Rows: [{
        RowType: "Section",
        Title: "Less Operating Expenses",
        Rows: [
          { RowType: "Row", Cells: [{ Value: "Professional Fees" }, { Value: "1.00" }] },
          { RowType: "Row", Cells: [{ Value: "Professional Fee" }, { Value: "1.00" }] },
          { RowType: "Row", Cells: [{ Value: "Personal Trainer" }, { Value: "2.00" }] },
          { RowType: "Row", Cells: [{ Value: "Personal Trainers" }, { Value: "3.00" }] },
          { RowType: "Row", Cells: [{ Value: "Water Expense" }, { Value: "1.00" }] }
        ]
      }]
    }]
  };
  const slice = operating.sliceProfitAndLoss(report);
  assert.equal(slice.personalTrainers, 5);
  assert.deepEqual(slice.otherOpex.map((line) => line.name), ["Water Expense"]);
  const weekRow = week("2026-01-11", { dd: 20, pos: 0 });
  const xeroClub = {
    payRuns: [{
      payRunId: "run-1",
      status: "POSTED",
      startDate: "2026-01-05",
      endDate: "2026-01-11",
      wages: 10,
      super: 1
    }],
    weeks: {
      "2026-01-11": {
        workersComp: 0,
        personalTrainers: slice.personalTrainers,
        otherOpex: slice.otherOpex,
        otherIncome: []
      }
    }
  };
  const first = operating.buildClubPeriod({
    club: "Bankstown",
    operating: validated.operating,
    weeks: [weekRow],
    xeroClub,
    view: "weekly"
  });
  const second = operating.buildClubPeriod({
    club: "580G",
    operating: validated.operating,
    weeks: [weekRow],
    xeroClub,
    view: "weekly"
  });
  const trainers = (period) => period.lines.find((line) => line.label === "Personal trainers");
  assert.equal(trainers(first).section, "trainers");
  assert.equal(trainers(first).amount, 5);
  assert.equal(first.lines.some((line) => line.section === "opex" && line.label === "Personal trainers"), false);
  assert.equal(first.labourBooked, 11);
  assert.equal(first.labourBookedPct, 55);
  assert.equal(first.netOperatingProfit, 20 - 11 - 5 - 1);
  const table = operating.statementRows(first);
  assert.equal(table.find((line) => line.label === "Personal trainers").amount, 5);
  assert.ok(table.findIndex((line) => line.label === "Workers compensation") < table.findIndex((line) => line.label === "Personal trainers"));
  assert.ok(table.findIndex((line) => line.label === "Personal trainers") < table.findIndex((line) => line.label === "Water Expense"));
  const total = operating.combinePeriods([first, second]);
  assert.equal(trainers(total).amount, 10);
  assert.equal(total.labourBooked, 22);
  assert.equal(operating.statementRows(total).find((line) => line.label === "Personal trainers").amount, 10);
});

test("wages and super stay unmarked until a pay run covers the selected weeks", () => {
  const validated = operating.validateOperating({});
  const selected = week("2026-01-11", { dd: 20, pos: 0 });
  const weeks = {
    "2026-01-11": {
      workersComp: 2,
      personalTrainers: 0,
      otherOpex: [{ name: "Water Expense", amount: 1 }],
      otherIncome: []
    }
  };
  const missing = operating.buildClubPeriod({
    club: "Bankstown",
    operating: validated.operating,
    weeks: [selected],
    xeroClub: { payRuns: [], weeks },
    view: "weekly"
  });
  const table = operating.statementRows(missing);
  assert.equal(missing.warnings.includes("labour-missing"), true);
  assert.equal(missing.warnings.includes("xero-missing"), false);
  assert.equal(table.find((line) => line.label === "Wages").note, "Xero labour not stored yet");
  assert.equal(table.find((line) => line.label === "Superannuation").note, "Xero labour not stored yet");
  assert.equal(table.find((line) => line.label === "Wages").amount, null);
  assert.equal(table.find((line) => line.label === "Workers compensation").amount, 2);
  assert.equal(missing.labourBooked, null);
  assert.equal(missing.labourBookedPct, null);
  assert.equal(missing.labourAdjustedPct, null);
  assert.equal(table.find((line) => line.label === "Labour % of revenue, as booked").pct, null);
  assert.equal(missing.netOperatingProfit, 17);
  assert.equal(operating.classifyAccount({ sectionKind: "expense", name: "Wages" }).bucket, "exclude");

  const outside = operating.buildClubPeriod({
    club: "Bankstown",
    operating: validated.operating,
    weeks: [selected],
    xeroClub: {
      payRuns: [{
        payRunId: "later",
        status: "POSTED",
        startDate: "2026-02-02",
        endDate: "2026-02-08",
        wages: 9,
        super: 1
      }],
      weeks
    },
    view: "weekly"
  });
  assert.equal(outside.labourMissing, true);
  assert.equal(operating.statementRows(outside).find((line) => line.label === "Wages").note, "Xero labour not stored yet");

  const covered = operating.buildClubPeriod({
    club: "580G",
    operating: validated.operating,
    weeks: [selected],
    xeroClub: {
      payRuns: [{
        payRunId: "run-1",
        status: "POSTED",
        startDate: "2026-01-05",
        endDate: "2026-01-11",
        wages: 4,
        super: 1
      }],
      weeks
    },
    view: "weekly"
  });
  assert.equal(covered.labourMissing, false);
  assert.equal(covered.lines.find((line) => line.label === "Wages").amount, 4);
  assert.equal(covered.labourBooked, 7);
  assert.equal(covered.labourBookedPct, 35);
  const total = operating.combinePeriods([missing, covered]);
  assert.equal(total.labourMissing, true);
  assert.equal(operating.statementRows(total).find((line) => line.label === "Wages").note, "Xero labour not stored yet");
  assert.equal(total.labourBookedPct, null);
});

test("a 26 week range with eight stored Xero weeks shows partial labour and the coverage note", () => {
  const validated = operating.validateOperating({});
  const end = "2026-06-28";
  const weeks = Array.from({ length: 26 }, (_, index) => week(operating.addDays(end, index * -7), { dd: 2, pos: 0 }));
  const covered = weeks.slice(0, 8);
  const xeroWeeks = Object.fromEntries(covered.map((item) => [item.weekEnding, {
    workersComp: 0,
    personalTrainers: 0,
    otherOpex: [],
    otherIncome: []
  }]));
  const period = operating.buildClubPeriod({
    club: "Bankstown",
    operating: validated.operating,
    weeks,
    xeroClub: {
      payRuns: [{
        payRunId: "run-1",
        status: "POSTED",
        startDate: covered[7].dateFrom,
        endDate: covered[0].dateTo,
        wages: 56,
        super: 0
      }],
      weeks: xeroWeeks
    },
    view: "weekly"
  });
  assert.equal(period.coverage.weeks, 26);
  assert.equal(period.coverage.pnl, 8);
  assert.equal(period.coverage.labour, 8);
  assert.equal(period.labourPartial, true);
  assert.equal(period.labourMissing, false);
  assert.equal(operating.coverageSentence(period.coverage), "Xero P&L covers 8 of 26 selected weeks; Xero labour covers 8 of 26 weeks");
  const table = operating.statementRows(period);
  assert.equal(table.find((line) => line.label === "Wages").partial, true);
  assert.equal(table.find((line) => line.label === "Superannuation").partial, true);
  assert.equal(table.find((line) => line.label === "Labour % of revenue, as booked").partial, true);
  assert.notEqual(table.find((line) => line.label === "Wages").note, "Xero labour not stored yet");
  assert.equal(period.weekCount, 26);
  assert.equal(period.membership, 52);
});

test("the Xero pull window is capped at 52 weeks and a later batch starts further back", () => {
  const now = new Date("2026-12-03T06:00:00.000Z");
  assert.equal(operating.MAX_PULL_WEEKS, 52);
  assert.equal(operating.weekWindows(now, 26).length, 26);
  assert.equal(operating.weekWindows(now, 80).length, 52);
  const first = operating.weekWindows(now, 1, 0);
  const skipped = operating.weekWindows(now, 1, 8);
  assert.equal(skipped[0].weekEnding, operating.addDays(first[0].weekEnding, -56));
});

test("merging a later Xero pull keeps older stored weeks and pay runs", () => {
  const merged = operating.mergeXeroStore({
    clubs: {
      Bankstown: {
        payRuns: [{ payRunId: "old", status: "POSTED", startDate: "2026-01-05", endDate: "2026-01-11", wages: 1, super: 0 }],
        weeks: { "2026-01-04": { workersComp: 1, otherOpex: [], otherIncome: [] } }
      }
    }
  }, {
    clubs: {
      Bankstown: {
        payRuns: [],
        weeks: { "2026-01-11": { workersComp: 2, otherOpex: [], otherIncome: [] } }
      }
    }
  });
  assert.equal(merged.clubs.Bankstown.weeks["2026-01-04"].workersComp, 1);
  assert.equal(merged.clubs.Bankstown.weeks["2026-01-11"].workersComp, 2);
  assert.equal(merged.clubs.Bankstown.payRuns[0].payRunId, "old");
});

test("Xero dates and the Thursday pull window use the latest completed Mon-Sun week", () => {
  assert.equal(operating.parseXeroDate(`/Date(${Date.UTC(2026, 0, 11)}+0000)/`), "2026-01-11");
  const week = operating.latestCompletedWeek(new Date("2026-12-03T06:00:00.000Z"));
  assert.equal(new Date(`${week.dateFrom}T00:00:00Z`).getUTCDay(), 1);
  assert.equal(new Date(`${week.weekEnding}T00:00:00Z`).getUTCDay(), 0);
  assert.equal(operating.addDays(week.dateFrom, 6), week.weekEnding);
  assert.equal(week.dateFrom, "2026-11-23");
  assert.equal(week.weekEnding, "2026-11-29");
  const windows = operating.weekWindows(new Date("2026-12-03T06:00:00.000Z"), 2);
  assert.equal(windows.length, 2);
  assert.equal(windows[1].weekEnding, "2026-11-22");
  assert.equal(operating.payRunSince(windows), operating.addDays(windows[1].dateFrom, -7 * operating.PAYRUN_LOOKBACK_WEEKS));
});

test("merging an Xero pull keeps older weeks and replaces a pay run by id", () => {
  const merged = operating.mergeXeroStore({
    clubs: {
      Bankstown: {
        payRuns: [{ payRunId: "run-1", status: "POSTED", startDate: "2026-01-05", endDate: "2026-01-11", wages: 1, super: 1 }],
        weeks: { "2026-01-04": { workersComp: 1, otherOpex: [], otherIncome: [] } }
      }
    }
  }, {
    clubs: {
      Bankstown: {
        payRuns: [{ PayRunID: "run-1", PayRunStatus: "POSTED", PayRunPeriodStartDate: "2026-01-05", PayRunPeriodEndDate: "2026-01-11", wages: 2, super: 2 }],
        weeks: { "2026-01-11": { workersComp: 2, otherOpex: [], otherIncome: [] } }
      }
    }
  });
  assert.equal(merged.clubs.Bankstown.payRuns.length, 1);
  assert.equal(merged.clubs.Bankstown.payRuns[0].wages, 2);
  assert.equal(merged.clubs.Bankstown.weeks["2026-01-04"].workersComp, 1);
  assert.equal(merged.clubs.Bankstown.weeks["2026-01-11"].workersComp, 2);
});

test("a cost model without owner inputs still saves, and owner inputs round-trip without echoing amounts", async () => {
  const previousClient = process.env.GOOGLE_CLIENT_ID;
  process.env.GOOGLE_CLIENT_ID = "test-client";
  try {
    let stored = "";
    const saved = response();
    const body = {
      ...costModel(),
      operating: {
        audPerUsd: 2,
        clubs: { Bankstown: { lines: { rent: { amount: 11, frequency: "weekly" }, cleaning: { amount: 11, frequency: "weekly" } } } }
      }
    };
    await handlePnlCostModel({
      method: "POST",
      headers: { authorization: "Bearer token" },
      body
    }, saved, {
      verify: async () => ({ email: ADMIN_EMAILS[1].toUpperCase() }),
      put: async (pathname, text) => {
        stored = text;
        assert.equal(pathname, "pnl-cost-model.json");
      }
    });
    assert.equal(saved.statusCode, 200);
    assert.equal(saved.body.operating, true);
    assert.equal(JSON.stringify(saved.body).includes("11"), false);
    const model = JSON.parse(stored);
    assert.equal(model.sets[0].clubs.Bankstown.fixedCashWeekly, 4);
    assert.equal(model.operating.clubs.Bankstown.lines.rent.gst, "ex");
    assert.equal(model.operating.clubs.Bankstown.lines.rent.amount, 11);
    assert.equal(model.operating.clubs.Woolooware.lines.cleaning.gst, "inc");
    assert.equal(model.operating.clubs.Bankstown.lines.royalty.gst, "free");
  } finally {
    if (previousClient == null) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = previousClient;
  }
});
