(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.FitnessManualActuals = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const CLUBS = ["Bankstown", "Wetherill Park", "580G", "Woolooware"];
  const MANUAL_FIELDS = [
    "coachInvoicesPaid",
    "activePts",
    "ptRentCollected",
    "conditioningClassCosts",
    "skillsClassCosts"
  ];
  const FIELD_LABELS = {
    coachInvoicesPaid: "Coach invoices paid",
    activePts: "Current active PTs",
    ptRentCollected: "PT rent collected",
    conditioningClassCosts: "Conditioning class costs",
    skillsClassCosts: "Skills class costs"
  };
  const COACH_COST_FIELDS = ["conditioningClassCosts", "skillsClassCosts", "coachInvoicesPaid"];
  const DAY = 24 * 60 * 60 * 1000;

  function round2(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  function manualActualKey(period, club) {
    return `${period}::${club}`;
  }

  function weekRecordKey(weekStart, club) {
    return manualActualKey(`week:${weekStart}`, club);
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

  function parseIsoUtc(iso) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ""));
    if (!match) return null;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const ms = Date.UTC(year, month - 1, day);
    const date = new Date(ms);
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
    return ms;
  }

  function isoFromUtc(ms) {
    return new Date(ms).toISOString().slice(0, 10);
  }

  function parseFlexibleDate(value) {
    const text = String(value || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return parseIsoUtc(text);
    const hapana = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
    if (!hapana) return null;
    const day = hapana[1].padStart(2, "0");
    const month = hapana[2].padStart(2, "0");
    return parseIsoUtc(`${hapana[3]}-${month}-${day}`);
  }

  function toIsoDate(value) {
    const text = String(value || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return parseIsoUtc(text) == null ? "" : text;
    const hapana = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
    if (!hapana) return "";
    const day = hapana[1].padStart(2, "0");
    const month = hapana[2].padStart(2, "0");
    const iso = `${hapana[3]}-${month}-${day}`;
    return parseIsoUtc(iso) == null ? "" : iso;
  }

  function mondayOnOrBefore(value) {
    const iso = toIsoDate(value);
    const ms = parseIsoUtc(iso);
    if (ms == null) return "";
    const day = new Date(ms).getUTCDay();
    const delta = day === 0 ? 6 : day - 1;
    return isoFromUtc(ms - delta * DAY);
  }

  function normaliseWeekStart(value) {
    const monday = mondayOnOrBefore(value);
    if (!monday) throw new Error("Choose a week before saving coach costs");
    return monday;
  }

  function displayUtc(ms) {
    return new Intl.DateTimeFormat("en-AU", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC"
    }).format(new Date(ms)).replace(/\bSept\b/g, "Sep");
  }

  function describeWeek(weekStart) {
    const monday = normaliseWeekStart(weekStart);
    const start = parseIsoUtc(monday);
    const end = start + 6 * DAY;
    return {
      weekStart: monday,
      weekEnding: isoFromUtc(end),
      period: `week:${monday}`,
      label: `Week starting ${displayUtc(start)}`,
      range: `${displayUtc(start)} to ${displayUtc(end)}`
    };
  }

  function periodBounds(row) {
    const item = row || {};
    const from = parseFlexibleDate(item.dateFrom);
    const to = parseFlexibleDate(item.dateTo);
    if (from != null && to != null) return from <= to ? { start: from, end: to } : { start: to, end: from };

    const id = String(item.period || "");
    const wrapped = /^(?:month|mtd|custom)-(\d{4}-\d{2}-\d{2})-(\d{4}-\d{2}-\d{2})$/.exec(id);
    if (wrapped) {
      const start = parseIsoUtc(wrapped[1]);
      const end = parseIsoUtc(wrapped[2]);
      if (start != null && end != null) return start <= end ? { start, end } : { start: end, end: start };
    }

    const month = /^(\d{4})-(\d{2})$/.exec(id);
    if (month) {
      const year = Number(month[1]);
      const monthIndex = Number(month[2]) - 1;
      return { start: Date.UTC(year, monthIndex, 1), end: Date.UTC(year, monthIndex + 1, 0) };
    }

    if (/^\d{4}-\d{2}-\d{2}$/.test(id) && parseIsoUtc(id) != null) {
      const end = parseIsoUtc(id);
      const sunday = new Date(end).getUTCDay() === 0;
      if (item.periodMode === "week" || sunday) return { start: end - 6 * DAY, end };
      return { start: end, end };
    }
    return null;
  }

  function mondaysOverlapping(start, end) {
    if (start == null || end == null) return [];
    const first = parseIsoUtc(mondayOnOrBefore(isoFromUtc(start)));
    const mondays = [];
    for (let monday = first; monday <= end; monday += 7 * DAY) {
      const sunday = monday + 6 * DAY;
      if (sunday >= start && monday <= end) mondays.push(isoFromUtc(monday));
    }
    return mondays;
  }

  function weekStartFromRecord(key, record) {
    if (record?.weekStart && mondayOnOrBefore(record.weekStart)) return mondayOnOrBefore(record.weekStart);
    const period = String(record?.period || String(key || "").split("::")[0] || "");
    if (period.startsWith("week:")) return mondayOnOrBefore(period.slice(5));
    return "";
  }

  function weeklyRecordsOverlapping(club, bounds, records) {
    if (!bounds) return [];
    return Object.entries(records || {}).flatMap(([key, record]) => {
      if (!record || (record.club && record.club !== club) || !key.endsWith(`::${club}`)) return [];
      const weekStart = weekStartFromRecord(key, record);
      const start = parseIsoUtc(weekStart);
      if (start == null) return [];
      const end = start + 6 * DAY;
      if (end < bounds.start || start > bounds.end) return [];
      return [record];
    });
  }

  function coachCostsForRow(row, records) {
    const source = records || {};
    const periodRecord = source[manualActualKey(row?.period, row?.club)] || null;
    const weekly = weeklyRecordsOverlapping(row?.club, periodBounds(row), source);
    const costs = {
      conditioningClassCosts: null,
      skillsClassCosts: null,
      paidClassCosts: null
    };
    for (const field of ["conditioningClassCosts", "skillsClassCosts"]) {
      const weeklyValues = weekly.map((record) => record[field]).filter(hasStoredNumber).map(Number);
      if (weeklyValues.length) costs[field] = round2(weeklyValues.reduce((sum, value) => sum + value, 0));
      else if (hasStoredNumber(periodRecord?.[field])) costs[field] = Number(periodRecord[field]);
    }
    const weeklyInvoices = weekly.map((record) => record.coachInvoicesPaid).filter(hasStoredNumber).map(Number);
    if (weeklyInvoices.length) costs.paidClassCosts = round2(weeklyInvoices.reduce((sum, value) => sum + value, 0));
    else if (hasStoredNumber(periodRecord?.coachInvoicesPaid)) costs.paidClassCosts = Number(periodRecord.coachInvoicesPaid);
    return costs;
  }

  function fieldsFromBody(body) {
    const source = { ...(body || {}) };
    if (!Object.prototype.hasOwnProperty.call(source, "coachInvoicesPaid")
      && Object.prototype.hasOwnProperty.call(source, "paidClassCosts")) {
      source.coachInvoicesPaid = source.paidClassCosts;
    }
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
      throw new Error("Enter active PTs, PT rent collected, coach invoices, or class costs before saving");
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
    if (details.weekStart) {
      next.weekStart = details.weekStart;
      next.weekEnding = details.weekEnding || prior.weekEnding || isoFromUtc(parseIsoUtc(details.weekStart) + 6 * DAY);
    }
    for (const key of MANUAL_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(fields, key)) next[key] = fields[key];
    }
    return next;
  }

  function applyManualActualsToRows(rows, records) {
    const source = records || {};
    return (rows || []).map((item) => {
      const record = source[manualActualKey(item.period, item.club)];
      const costs = coachCostsForRow(item, source);
      const actuals = { ...(item.actuals || {}) };
      actuals.conditioningClassCosts = costs.conditioningClassCosts;
      actuals.skillsClassCosts = costs.skillsClassCosts;
      actuals.paidClassCosts = costs.paidClassCosts;
      if (hasStoredNumber(record?.activePts)) actuals.activePts = Number(record.activePts);
      if (hasStoredNumber(record?.ptRentCollected)) actuals.ptRentCollected = Number(record.ptRentCollected);
      return { ...item, actuals };
    });
  }

  return {
    CLUBS,
    MANUAL_FIELDS,
    COACH_COST_FIELDS,
    round2,
    manualActualKey,
    weekRecordKey,
    hasStoredNumber,
    manualActualMissing,
    mondayOnOrBefore,
    normaliseWeekStart,
    describeWeek,
    periodBounds,
    mondaysOverlapping,
    weeklyRecordsOverlapping,
    coachCostsForRow,
    fieldsFromBody,
    mergeManualRecord,
    applyManualActualsToRows
  };
});
