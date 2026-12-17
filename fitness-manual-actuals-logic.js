(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FitnessManualActuals = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const CLUBS = ["Bankstown", "Wetherill Park", "580G", "Woolooware"];
  const MANUAL_FIELDS = ["coachInvoicesPaid", "activePts", "ptRentCollected"];
  const FIELD_LABELS = {
    coachInvoicesPaid: "Coach invoices paid",
    activePts: "Current active PTs",
    ptRentCollected: "PT rent collected"
  };

  function round2(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  function manualActualKey(period, club) {
    return `${period}::${club}`;
  }

  function hasStoredNumber(value) {
    if (value === null || value === undefined || value === "") return false;
    return Number.isFinite(Number(value));
  }

  function manualActualMissing(actualValue, storedValue) {
    if (hasStoredNumber(storedValue)) return false;
    if (actualValue === null || actualValue === undefined || actualValue === "") return true;
    return !Number(actualValue);
  }

  function fieldsFromBody(body) {
    const source = body || {};
    const fields = {};
    for (const key of MANUAL_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
      const raw = source[key];
      if (raw === null || raw === undefined || raw === "") continue;
      const value = Number(raw);
      if (!Number.isFinite(value) || value < 0) {
        throw new Error(`${FIELD_LABELS[key]} must be zero or greater`);
      }
      fields[key] = key === "activePts" ? Math.round(value) : round2(value);
    }
    if (!Object.keys(fields).length) {
      throw new Error("Enter active PTs, PT rent collected, or coach invoices before saving");
    }
    return fields;
  }

  function mergeManualRecord(existing, details) {
    const prior = existing || {};
    const fields = details.fields || {};
    const next = {
      ...prior,
      period: details.period,
      periodLabel: details.periodLabel || prior.periodLabel || details.period,
      periodRange: details.periodRange == null || details.periodRange === ""
        ? (prior.periodRange || "")
        : String(details.periodRange),
      club: details.club,
      updated: details.updated
    };
    for (const key of MANUAL_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(fields, key)) next[key] = fields[key];
    }
    return next;
  }

  function applyManualActualsToRows(rows, records) {
    const source = records || {};
    return (rows || []).map((item) => {
      const record = source[manualActualKey(item.period, item.club)];
      const actuals = { ...(item.actuals || {}) };
      actuals.paidClassCosts = hasStoredNumber(record?.coachInvoicesPaid) ? Number(record.coachInvoicesPaid) : 0;
      if (hasStoredNumber(record?.activePts)) actuals.activePts = Number(record.activePts);
      if (hasStoredNumber(record?.ptRentCollected)) actuals.ptRentCollected = Number(record.ptRentCollected);
      return { ...item, actuals };
    });
  }

  return {
    CLUBS,
    MANUAL_FIELDS,
    round2,
    manualActualKey,
    hasStoredNumber,
    manualActualMissing,
    fieldsFromBody,
    mergeManualRecord,
    applyManualActualsToRows
  };
});
