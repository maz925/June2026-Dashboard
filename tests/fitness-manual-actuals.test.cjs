const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("stream");
const logic = require("../fitness-manual-actuals-logic");
const handler = require("../api/fitness-manual-actuals");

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

function jsonRequest({ method, body, headers = {} }) {
  const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  request.method = method;
  request.url = "/api/fitness-manual-actuals";
  request.headers = headers;
  return request;
}

function memoryBlob(initial) {
  let stored = initial || null;
  return {
    async get() {
      if (!stored) return null;
      return {
        statusCode: 200,
        stream: Readable.from([Buffer.from(stored)])
      };
    },
    async put(pathname, text, options) {
      assert.equal(pathname, handler.STORAGE_PATH);
      assert.equal(options.access, "private");
      assert.equal(options.allowOverwrite, true);
      stored = text;
    },
    read() {
      return stored ? JSON.parse(stored) : null;
    }
  };
}

function allowAll() {
  return {
    authoriseRead: async () => true,
    authoriseMutation: async () => true
  };
}

test("manual actual fields merge without dropping values that were not sent", () => {
  const prior = {
    period: "2099-01",
    periodLabel: "Sample period",
    periodRange: "1 Jan to 7 Jan 2099",
    club: "Bankstown",
    coachInvoicesPaid: 5,
    activePts: 2,
    ptRentCollected: 8
  };
  const rentOnly = logic.mergeManualRecord(prior, {
    period: "2099-01",
    periodLabel: "Sample period",
    periodRange: "1 Jan to 7 Jan 2099",
    club: "Bankstown",
    fields: logic.fieldsFromBody({ activePts: 4, ptRentCollected: 12.5 }),
    updated: "2099-01-08T00:00:00.000Z"
  });
  assert.equal(rentOnly.coachInvoicesPaid, 5);
  assert.equal(rentOnly.activePts, 4);
  assert.equal(rentOnly.ptRentCollected, 12.5);

  const invoicesOnly = logic.mergeManualRecord(rentOnly, {
    period: "2099-01",
    periodLabel: "",
    periodRange: "",
    club: "Bankstown",
    fields: logic.fieldsFromBody({ coachInvoicesPaid: 9 }),
    updated: "2099-01-09T00:00:00.000Z"
  });
  assert.equal(invoicesOnly.coachInvoicesPaid, 9);
  assert.equal(invoicesOnly.activePts, 4);
  assert.equal(invoicesOnly.ptRentCollected, 12.5);
  assert.equal(invoicesOnly.periodLabel, "Sample period");
  assert.equal(invoicesOnly.periodRange, "1 Jan to 7 Jan 2099");
});

test("a blank manual field is omitted and a negative value is rejected", () => {
  const fields = logic.fieldsFromBody({ activePts: "", ptRentCollected: 3, coachInvoicesPaid: null });
  assert.deepEqual(fields, { ptRentCollected: 3 });
  assert.throws(() => logic.fieldsFromBody({ activePts: -1 }), /Current active PTs must be zero or greater/);
  assert.throws(() => logic.fieldsFromBody({}), /class costs before saving/);
});

test("saved manual actuals are applied per club and missing figures stay distinguishable from No data", () => {
  const rows = [
    {
      period: "2099-01",
      club: "Bankstown",
      actuals: { activePts: 0, ptRentCollected: 0, paidClassCosts: 4, conditioningClassCosts: 1, totalCheckins: 9 }
    },
    {
      period: "2099-01",
      club: "580G",
      actuals: { activePts: 6, ptRentCollected: 11, paidClassCosts: 2 }
    }
  ];
  const applied = logic.applyManualActualsToRows(rows, {
    "2099-01::Bankstown": { activePts: 3, ptRentCollected: 10, coachInvoicesPaid: 7 }
  });

  assert.equal(applied[0].actuals.activePts, 3);
  assert.equal(applied[0].actuals.ptRentCollected, 10);
  assert.equal(applied[0].actuals.paidClassCosts, 7);
  assert.equal(applied[0].actuals.conditioningClassCosts, null);
  assert.equal(applied[0].actuals.totalCheckins, 9);
  assert.equal(rows[0].actuals.activePts, 0);
  assert.equal(rows[0].actuals.paidClassCosts, 4);

  assert.equal(logic.manualActualMissing(applied[0].actuals.activePts, 3), false);
  assert.equal(logic.manualActualMissing(applied[0].actuals.ptRentCollected, 10), false);
  assert.equal(logic.manualActualMissing(0, undefined), true);
  assert.equal(logic.manualActualMissing(0, 0), false);
  assert.equal(logic.manualActualMissing(applied[1].actuals.activePts, undefined), false);

  const invoicesOnly = logic.applyManualActualsToRows(rows, {
    "2099-01::Bankstown": { coachInvoicesPaid: 5 }
  });
  assert.equal(invoicesOnly[0].actuals.paidClassCosts, 5);
  assert.equal(invoicesOnly[0].actuals.activePts, 0);
  assert.equal(invoicesOnly[0].actuals.ptRentCollected, 0);

  const rentOnly = logic.applyManualActualsToRows(rows, {
    "2099-01::580G": { activePts: 1, ptRentCollected: 2 }
  });
  assert.equal(rentOnly[1].actuals.activePts, 1);
  assert.equal(rentOnly[1].actuals.ptRentCollected, 2);
  assert.equal(rentOnly[1].actuals.paidClassCosts, null);
  assert.equal(rentOnly[0].actuals.paidClassCosts, null);
  assert.equal(rentOnly[0].actuals.activePts, 0);
});

test("weekly coach costs sum into a longer period and an exact week stays on that week", () => {
  const records = {
    "2099-01::Bankstown": { period: "2099-01", club: "Bankstown", activePts: 3, ptRentCollected: 8, coachInvoicesPaid: 9 },
    "week:2099-01-05::Bankstown": { period: "week:2099-01-05", weekStart: "2099-01-05", club: "Bankstown", conditioningClassCosts: 4, skillsClassCosts: 2 },
    "week:2099-01-12::Bankstown": { period: "week:2099-01-12", weekStart: "2099-01-12", club: "Bankstown", conditioningClassCosts: 6, skillsClassCosts: 1, coachInvoicesPaid: 3 },
    "week:2099-02-02::Bankstown": { period: "week:2099-02-02", weekStart: "2099-02-02", club: "Bankstown", conditioningClassCosts: 50 }
  };
  const month = logic.coachCostsForRow({
    period: "2099-01",
    club: "Bankstown",
    dateFrom: "01/01/2099",
    dateTo: "31/01/2099"
  }, records);
  assert.equal(month.conditioningClassCosts, 10);
  assert.equal(month.skillsClassCosts, 3);
  assert.equal(month.paidClassCosts, 3);

  const monthWithoutWeeklyInvoices = logic.coachCostsForRow({
    period: "2099-01",
    club: "Bankstown"
  }, {
    "2099-01::Bankstown": records["2099-01::Bankstown"],
    "week:2099-01-05::Bankstown": records["week:2099-01-05::Bankstown"]
  });
  assert.equal(monthWithoutWeeklyInvoices.conditioningClassCosts, 4);
  assert.equal(monthWithoutWeeklyInvoices.skillsClassCosts, 2);
  assert.equal(monthWithoutWeeklyInvoices.paidClassCosts, 9);

  const exactWeek = logic.coachCostsForRow({
    period: "2099-01-11",
    periodMode: "week",
    club: "Bankstown",
    dateFrom: "05/01/2099",
    dateTo: "11/01/2099"
  }, {
    ...records,
    "2099-01-11::Bankstown": { period: "2099-01-11", club: "Bankstown", coachInvoicesPaid: 7 }
  });
  assert.equal(exactWeek.conditioningClassCosts, 4);
  assert.equal(exactWeek.skillsClassCosts, 2);
  assert.equal(exactWeek.paidClassCosts, 7);

  const applied = logic.applyManualActualsToRows([
    { period: "2099-01", club: "Bankstown", dateFrom: "01/01/2099", dateTo: "31/01/2099", actuals: { totalCheckins: 2, activePts: 0 } },
    { period: "2099-01", club: "580G", dateFrom: "01/01/2099", dateTo: "31/01/2099", actuals: { totalCheckins: 2 } }
  ], records);
  assert.equal(applied[0].actuals.conditioningClassCosts, 10);
  assert.equal(applied[0].actuals.skillsClassCosts, 3);
  assert.equal(applied[0].actuals.paidClassCosts, 3);
  assert.equal(applied[0].actuals.activePts, 3);
  assert.equal(applied[0].actuals.ptRentCollected, 8);
  assert.equal(applied[0].actuals.totalCheckins, 2);
  assert.equal(applied[1].actuals.conditioningClassCosts, null);
  assert.equal(applied[1].actuals.paidClassCosts, null);
  assert.equal(logic.normaliseWeekStart("2099-01-07"), "2099-01-05");
  assert.equal(logic.describeWeek("2099-01-05").weekEnding, "2099-01-11");
});

test("unauthenticated fitness manual actual requests return 401 and do not touch storage", async () => {
  const previous = {
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    CRON_SECRET: process.env.CRON_SECRET
  };
  process.env.GOOGLE_CLIENT_ID = "test-client-id";
  process.env.CRON_SECRET = "test-cron-secret";
  const get = async () => { throw new Error("storage should not be read"); };
  const put = async () => { throw new Error("storage should not be written"); };
  try {
    const deniedGet = response();
    await handler(jsonRequest({ method: "GET" }), deniedGet, { get, put });
    assert.equal(deniedGet.statusCode, 401);
    assert.equal(deniedGet.body.error, "Sign in required");

    const deniedPost = response();
    await handler(jsonRequest({
      method: "POST",
      body: { club: "Bankstown", period: "2099-01", activePts: 2 }
    }), deniedPost, { get, put });
    assert.equal(deniedPost.statusCode, 401);
    assert.equal(deniedPost.body.error, "Sign in required");

    const deniedWeek = response();
    await handler(jsonRequest({
      method: "POST",
      body: { club: "Bankstown", weekStart: "2099-01-05", conditioningClassCosts: 4 }
    }), deniedWeek, { get, put });
    assert.equal(deniedWeek.statusCode, 401);
    assert.equal(deniedWeek.body.error, "Sign in required");
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("the manual actuals endpoint saves PT rent and coach invoices as partial updates", async () => {
  const blob = memoryBlob();
  const auth = allowAll();
  const first = response();
  await handler(jsonRequest({
    method: "POST",
    body: {
      club: "Bankstown",
      period: "2099-01",
      periodLabel: "Sample period",
      periodRange: "1 Jan to 7 Jan 2099",
      coachInvoicesPaid: 5
    }
  }), first, { ...auth, get: blob.get, put: blob.put });
  assert.equal(first.statusCode, 200);
  assert.equal(first.body.stored, true);
  assert.equal(first.body.records["2099-01::Bankstown"].coachInvoicesPaid, 5);
  assert.equal(Object.hasOwn(first.body.records["2099-01::Bankstown"], "activePts"), false);

  const second = response();
  await handler(jsonRequest({
    method: "POST",
    body: {
      club: "Bankstown",
      period: "2099-01",
      activePts: 4,
      ptRentCollected: 12.26
    }
  }), second, { ...auth, get: blob.get, put: blob.put });
  assert.equal(second.statusCode, 200);
  const bankstown = second.body.records["2099-01::Bankstown"];
  assert.equal(bankstown.coachInvoicesPaid, 5);
  assert.equal(bankstown.activePts, 4);
  assert.equal(bankstown.ptRentCollected, 12.26);
  assert.equal(bankstown.periodLabel, "Sample period");

  const third = response();
  await handler(jsonRequest({
    method: "POST",
    body: {
      club: "580G",
      period: "2099-01",
      activePts: 1
    }
  }), third, { ...auth, get: blob.get, put: blob.put });
  assert.equal(third.body.records["2099-01::Bankstown"].ptRentCollected, 12.26);
  assert.equal(third.body.records["2099-01::Bankstown"].coachInvoicesPaid, 5);
  assert.equal(third.body.records["2099-01::580G"].activePts, 1);
  assert.equal(Object.hasOwn(third.body.records["2099-01::580G"], "coachInvoicesPaid"), false);
  assert.equal(Object.hasOwn(third.body.records["2099-01::580G"], "ptRentCollected"), false);

  const invoicesAgain = response();
  await handler(jsonRequest({
    method: "POST",
    body: {
      club: "Bankstown",
      period: "2099-01",
      coachInvoicesPaid: 9
    }
  }), invoicesAgain, { ...auth, get: blob.get, put: blob.put });
  assert.equal(invoicesAgain.body.records["2099-01::Bankstown"].coachInvoicesPaid, 9);
  assert.equal(invoicesAgain.body.records["2099-01::Bankstown"].activePts, 4);
  assert.equal(invoicesAgain.body.records["2099-01::Bankstown"].ptRentCollected, 12.26);

  const loaded = response();
  await handler(jsonRequest({ method: "GET" }), loaded, { ...auth, get: blob.get, put: blob.put });
  assert.equal(loaded.statusCode, 200);
  assert.equal(loaded.body.records["2099-01::Bankstown"].activePts, 4);
  assert.equal(loaded.body.records["2099-01::580G"].activePts, 1);

  const rejected = response();
  await handler(jsonRequest({
    method: "POST",
    body: { club: "Bankstown", period: "2099-01", ptRentCollected: -2 }
  }), rejected, { ...auth, get: blob.get, put: blob.put });
  assert.equal(rejected.statusCode, 500);
  assert.match(rejected.body.error, /PT rent collected must be zero or greater/);
  assert.equal(blob.read().records["2099-01::Bankstown"].ptRentCollected, 12.26);

  const missingClub = response();
  await handler(jsonRequest({
    method: "POST",
    body: { club: "Nowhere", period: "2099-01", activePts: 1 }
  }), missingClub, { ...auth, get: blob.get, put: blob.put });
  assert.equal(missingClub.statusCode, 500);
  assert.match(missingClub.body.error, /Choose a valid club/);

  const weekly = response();
  await handler(jsonRequest({
    method: "POST",
    body: {
      club: "Bankstown",
      weekStart: "2099-01-07",
      conditioningClassCosts: 4
    }
  }), weekly, { ...auth, get: blob.get, put: blob.put });
  assert.equal(weekly.statusCode, 200);
  const weekRecord = weekly.body.records["week:2099-01-05::Bankstown"];
  assert.equal(weekRecord.weekStart, "2099-01-05");
  assert.equal(weekRecord.weekEnding, "2099-01-11");
  assert.equal(weekRecord.conditioningClassCosts, 4);
  assert.equal(Object.hasOwn(weekRecord, "skillsClassCosts"), false);
  assert.equal(Object.hasOwn(weekRecord, "activePts"), false);
  assert.equal(weekly.body.records["2099-01::Bankstown"].coachInvoicesPaid, 9);
  assert.equal(weekly.body.records["2099-01::Bankstown"].activePts, 4);
  assert.equal(weekly.body.records["2099-01::Bankstown"].ptRentCollected, 12.26);

  const weeklySkills = response();
  await handler(jsonRequest({
    method: "POST",
    body: {
      club: "Bankstown",
      weekStart: "2099-01-05",
      skillsClassCosts: 2,
      paidClassCosts: 3
    }
  }), weeklySkills, { ...auth, get: blob.get, put: blob.put });
  const mergedWeek = weeklySkills.body.records["week:2099-01-05::Bankstown"];
  assert.equal(mergedWeek.conditioningClassCosts, 4);
  assert.equal(mergedWeek.skillsClassCosts, 2);
  assert.equal(mergedWeek.coachInvoicesPaid, 3);
  assert.equal(Object.hasOwn(mergedWeek, "paidClassCosts"), false);
  assert.equal(weeklySkills.body.records["2099-01::Bankstown"].ptRentCollected, 12.26);

  const rejectedCost = response();
  await handler(jsonRequest({
    method: "POST",
    body: { club: "Woolooware", weekStart: "2099-01-05", conditioningClassCosts: -1 }
  }), rejectedCost, { ...auth, get: blob.get, put: blob.put });
  assert.equal(rejectedCost.statusCode, 500);
  assert.match(rejectedCost.body.error, /Conditioning class costs must be zero or greater/);
  assert.equal(blob.read().records["week:2099-01-05::Bankstown"].conditioningClassCosts, 4);
  assert.equal(Object.hasOwn(blob.read().records, "week:2099-01-05::Woolooware"), false);
});
