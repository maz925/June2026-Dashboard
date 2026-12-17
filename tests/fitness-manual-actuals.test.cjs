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
  assert.throws(() => logic.fieldsFromBody({}), /Enter active PTs, PT rent collected, or coach invoices/);
});

test("saved manual actuals are applied per club and missing figures stay distinguishable from No data", () => {
  const rows = [
    {
      period: "2099-01",
      club: "Bankstown",
      actuals: { activePts: 0, ptRentCollected: 0, paidClassCosts: 4, conditioningClassCosts: 1 }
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
  assert.equal(applied[0].actuals.conditioningClassCosts, 1);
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
  assert.equal(rentOnly[1].actuals.paidClassCosts, 0);
  assert.equal(rentOnly[0].actuals.paidClassCosts, 0);
  assert.equal(rentOnly[0].actuals.activePts, 0);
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
});
