(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PnlOperating = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const CLUBS = ["Bankstown", "Wetherill Park", "580G", "Woolooware"];
  const TIME_ZONE = "Australia/Sydney";
  const GST_DIVISOR = 1.1;
  const PAYRUN_LOOKBACK_WEEKS = 8;

  // Per-line defaults. Rent is entered ex GST at every club. Royalty is GST-free.
  // Every other owner-entered amount defaults to inc GST and is stored ex GST.
  const LINE_DEFS = [
    { key: "rent", label: "Rent", frequency: "monthly", gst: "ex" },
    { key: "royalty", label: "Royalty", frequency: "monthly", gst: "free", currency: "USD" },
    { key: "insurance", label: "Insurance", frequency: "monthly", gst: "inc" },
    { key: "consulting", label: "Consulting fee", frequency: "weekly", gst: "inc", percent: true },
    { key: "marketingAgency", label: "Marketing agency fee", frequency: "weekly", gst: "inc" },
    { key: "advertising", label: "Advertising spend", frequency: "weekly", gst: "inc" },
    { key: "cleaning", label: "Cleaning", frequency: "weekly", gst: "inc" },
    { key: "bookkeeping", label: "Bookkeeping", frequency: "weekly", gst: "inc" },
    { key: "accounting", label: "Accounting", frequency: "monthly", gst: "inc" },
    { key: "electricity", label: "Electricity (estimate)", frequency: "monthly", gst: "inc" }
  ];

  const LABOUR_LABELS = ["Wages", "Superannuation", "Workers compensation"];

  const EXCLUSION_RULES = [
    { reason: "freight", pattern: /freight|courier/i },
    { reason: "repairs", pattern: /repair|maintenance/i },
    { reason: "travel", pattern: /travel/i },
    { reason: "legal", pattern: /\blegal\b/i },
    { reason: "interest", pattern: /\binterest\b/i },
    { reason: "depreciation", pattern: /depreciat|amortis/i },
    { reason: "equipment-hire", pattern: /equipment\s*hire/i },
    { reason: "motor-vehicle", pattern: /motor\s*vehicle/i },
    { reason: "tools", pattern: /tools?\s*(?:&|and)\s*equipment/i },
    { reason: "income-tax", pattern: /income\s*tax/i }
  ];

  const OWNER_REPLACED_RULES = [
    { reason: "rent", pattern: /\brent\b/i },
    { reason: "royalty", pattern: /royalt/i },
    { reason: "subscription", pattern: /subscription|computer|software|\bIT\b/i },
    { reason: "insurance", pattern: /\binsurance\b/i },
    { reason: "consulting", pattern: /consult/i },
    { reason: "marketing", pattern: /marketing/i },
    { reason: "advertising", pattern: /advertis/i },
    { reason: "cleaning", pattern: /clean/i },
    { reason: "bookkeeping", pattern: /book\s*keep/i },
    { reason: "bookkeeping", pattern: /professional\s+fees?/i },
    { reason: "accounting", pattern: /\baccount(?:ing|ant|ants)\b/i },
    { reason: "electricity", pattern: /telephone|internet|utilit|gas|electric|\bpower\b/i }
  ];

  const PROFIT_TOTAL = /^(gross|net)\s+profit$/i;
  const PERSONAL_TRAINERS = /personal\s+trainers?/i;
  const WORKERS_COMP = /workers?\s*comp|workcover|work\s*cover|workers?\s*compensation/i;
  const WAGES = /\bwages?\b|\bsalar(?:y|ies)\b|\bpayroll\b|\bsuperannuation\b|\bsuper\b/i;

  function round2(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  function round1(value) {
    return Math.round((value + Number.EPSILON) * 10) / 10;
  }

  function defaultGst(key) {
    const def = LINE_DEFS.find((line) => line.key === key);
    return def ? def.gst : "inc";
  }

  function isoDate(value) {
    const text = String(value || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
    const [year, month, day] = text.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return "";
    return text;
  }

  function addDays(iso, days) {
    const [year, month, day] = isoDate(iso).split("-").map(Number);
    if (!year) return "";
    const date = new Date(Date.UTC(year, month - 1, day));
    date.setUTCDate(date.getUTCDate() + days);
    return date.toISOString().slice(0, 10);
  }

  function countDays(start, end) {
    const from = isoDate(start);
    const to = isoDate(end);
    if (!from || !to || to < from) return 0;
    const [y1, m1, d1] = from.split("-").map(Number);
    const [y2, m2, d2] = to.split("-").map(Number);
    return Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86400000) + 1;
  }

  function daysInMonth(year, month) {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
  }

  function weekEndingSunday(iso) {
    const text = isoDate(iso);
    if (!text) return "";
    const [year, month, day] = text.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    const weekday = date.getUTCDay();
    if (weekday !== 0) date.setUTCDate(date.getUTCDate() + (7 - weekday));
    return date.toISOString().slice(0, 10);
  }

  function sydneyCalendarDate(date = new Date()) {
    const parts = new Intl.DateTimeFormat("en-AU", {
      timeZone: TIME_ZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).formatToParts(date);
    const get = (type) => Number(parts.find((part) => part.type === type)?.value);
    return new Date(Date.UTC(get("year"), get("month") - 1, get("day")));
  }

  function latestCompletedWeek(now = new Date()) {
    const today = sydneyCalendarDate(now).toISOString().slice(0, 10);
    const day = new Date(`${today}T00:00:00Z`).getUTCDay();
    const daysSinceThursday = (day - 4 + 7) % 7;
    const latestThursday = addDays(today, -daysSinceThursday);
    const end = addDays(latestThursday, -4);
    const start = addDays(end, -6);
    return { dateFrom: start, dateTo: end, weekEnding: end };
  }

  function shiftWeek(window, days) {
    if (!days) return { ...window };
    const dateTo = addDays(window.dateTo, days);
    return {
      dateFrom: addDays(window.dateFrom, days),
      dateTo,
      weekEnding: dateTo
    };
  }

  const MAX_PULL_WEEKS = 52;

  function weekWindows(now, count, skip = 0) {
    const latest = latestCompletedWeek(now);
    const weeks = Math.max(1, Math.min(MAX_PULL_WEEKS, Math.floor(Number(count) || 1)));
    const offset = Math.max(0, Math.floor(Number(skip) || 0));
    return Array.from({ length: weeks }, (_, index) => shiftWeek(latest, (offset + index) * -7));
  }

  function payRunSince(windows) {
    const earliest = windows[windows.length - 1] || latestCompletedWeek();
    return addDays(earliest.dateFrom, -7 * PAYRUN_LOOKBACK_WEEKS);
  }

  function parseXeroDate(value) {
    if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
    const text = String(value || "").trim();
    const iso = isoDate(text);
    if (iso) return iso;
    const match = /\/Date\((-?\d+)/.exec(text);
    if (!match) return "";
    const date = new Date(Number(match[1]));
    if (Number.isNaN(date.getTime())) return "";
    return date.toISOString().slice(0, 10);
  }

  function payslipTotals(payslips) {
    if (!Array.isArray(payslips) || !payslips.length) return null;
    let wages = 0;
    let superAmount = 0;
    for (const slip of payslips) {
      const wage = Number(slip?.Wages);
      const superValue = Number(slip?.Super);
      if (!Number.isFinite(wage) && !Number.isFinite(superValue)) return null;
      wages += Number.isFinite(wage) ? wage : 0;
      superAmount += Number.isFinite(superValue) ? superValue : 0;
    }
    return { wages, super: superAmount };
  }

  function payRunNeedsDetail(raw) {
    return String(raw?.PayRunStatus || raw?.status || "").toUpperCase() === "POSTED" && !payslipTotals(raw?.Payslips);
  }

  function normalisePayRun(raw) {
    const totals = payslipTotals(raw?.Payslips);
    const wages = totals ? totals.wages : Number(raw?.wages);
    const superAmount = totals ? totals.super : Number(raw?.super);
    return {
      payRunId: String(raw?.PayRunID || raw?.payRunId || ""),
      status: String(raw?.PayRunStatus || raw?.status || "").toUpperCase(),
      startDate: parseXeroDate(raw?.PayRunPeriodStartDate || raw?.startDate),
      endDate: parseXeroDate(raw?.PayRunPeriodEndDate || raw?.endDate),
      wages: Number.isFinite(wages) ? wages : 0,
      super: Number.isFinite(superAmount) ? superAmount : 0
    };
  }

  function allocatePayRun(payRun) {
    const run = payRun?.payRunId ? payRun : normalisePayRun(payRun);
    if (run.status !== "POSTED") return [];
    if (!run.startDate || !run.endDate || run.endDate < run.startDate) return [];
    const length = countDays(run.startDate, run.endDate);
    if (!length) return [];
    const days = [];
    let cursor = run.startDate;
    while (cursor <= run.endDate) {
      days.push({
        date: cursor,
        weekEnding: weekEndingSunday(cursor),
        wages: run.wages / length,
        super: run.super / length
      });
      cursor = addDays(cursor, 1);
    }
    return days;
  }

  function sectionKindFromTitle(title) {
    const text = String(title || "");
    if (/other\s*income/i.test(text)) return "otherIncome";
    if (/cost of sales|operating expense|other expense|expense/i.test(text)) return "expense";
    if (/income|revenue|sales/i.test(text)) return "income";
    return "";
  }

  function parseProfitAndLoss(body) {
    const report = body?.Reports?.[0] || body?.reports?.[0] || null;
    const rows = [];
    walkReportRows(report?.Rows || report?.rows || [], "", rows);
    return rows;
  }

  function walkReportRows(items, parentKind, out) {
    items.forEach((row) => {
      const rowType = row?.RowType || row?.rowType;
      if (rowType === "Section") {
        const title = row.Title || row.title || "";
        const kind = sectionKindFromTitle(title) || parentKind;
        walkReportRows(row.Rows || row.rows || [], kind, out);
        return;
      }
      if (rowType !== "Row") return;
      const cells = row.Cells || row.cells || [];
      const name = String(cells[0]?.Value ?? cells[0]?.value ?? "").trim();
      const rawAmount = cells.length ? (cells[cells.length - 1]?.Value ?? cells[cells.length - 1]?.value) : "";
      const amount = Number(String(rawAmount ?? "").replace(/,/g, ""));
      if (!name || !Number.isFinite(amount)) return;
      const sectionKind = parentKind || "unknown";
      if (PROFIT_TOTAL.test(name) || sectionKind === "unknown") return;
      out.push({ sectionKind, name, amount });
    });
  }

  function classifyAccount(row) {
    const name = String(row?.name || "");
    if (PROFIT_TOTAL.test(name)) return { bucket: "ignore", reason: "profit-total" };
    if (row?.sectionKind === "unknown" || !row?.sectionKind) return { bucket: "ignore", reason: "untitled-section" };
    if (row?.sectionKind === "income") return { bucket: "ignore", reason: "trading-income" };
    if (row?.sectionKind === "otherIncome") return { bucket: "otherIncome", reason: "other-income" };
    if (PERSONAL_TRAINERS.test(name)) return { bucket: "personalTrainers", reason: "personal-trainers" };
    if (WORKERS_COMP.test(name)) return { bucket: "workersComp", reason: "workers-comp" };
    if (WAGES.test(name)) return { bucket: "exclude", reason: "payroll" };
    for (const rule of EXCLUSION_RULES) {
      if (rule.pattern.test(name)) return { bucket: "exclude", reason: rule.reason };
    }
    for (const rule of OWNER_REPLACED_RULES) {
      if (rule.pattern.test(name)) return { bucket: "exclude", reason: rule.reason };
    }
    if (row?.sectionKind === "expense") return { bucket: "otherOpex", reason: "opex" };
    return { bucket: "ignore", reason: "unclassified" };
  }

  function sliceProfitAndLoss(body) {
    let workersComp = 0;
    let personalTrainers = 0;
    const otherOpex = [];
    const otherIncome = [];
    parseProfitAndLoss(body).forEach((row) => {
      const classified = classifyAccount(row);
      if (classified.bucket === "workersComp") workersComp += row.amount;
      else if (classified.bucket === "personalTrainers") personalTrainers += row.amount;
      else if (classified.bucket === "otherOpex") pushNamed(otherOpex, row.name, row.amount);
      else if (classified.bucket === "otherIncome") pushNamed(otherIncome, row.name, row.amount);
    });
    return {
      workersComp: round2(workersComp),
      personalTrainers: round2(personalTrainers),
      otherOpex: otherOpex.map((line) => ({ name: line.name, amount: round2(line.amount) })),
      otherIncome: otherIncome.map((line) => ({ name: line.name, amount: round2(line.amount) }))
    };
  }

  function pushNamed(list, name, amount) {
    const found = list.find((line) => line.name === name);
    if (found) found.amount += amount;
    else list.push({ name, amount });
  }

  function mergeXeroStore(existing, incoming) {
    const clubs = { ...(existing?.clubs || {}) };
    Object.entries(incoming?.clubs || {}).forEach(([club, pulled]) => {
      const prior = clubs[club] || { payRuns: [], weeks: {} };
      const runs = new Map();
      (prior.payRuns || []).forEach((run) => {
        if (run?.payRunId) runs.set(run.payRunId, run);
      });
      (pulled.payRuns || []).forEach((run) => {
        const clean = normalisePayRun(run);
        if (clean.payRunId && clean.status === "POSTED") runs.set(clean.payRunId, clean);
      });
      clubs[club] = {
        payRuns: [...runs.values()],
        weeks: { ...(prior.weeks || {}), ...(pulled.weeks || {}) }
      };
    });
    return {
      version: "pnl-xero-v1",
      updated: incoming?.updated || new Date().toISOString(),
      clubs,
      failures: Array.isArray(incoming?.failures) ? incoming.failures : []
    };
  }

  function finiteAmount(value) {
    if (value == null || value === "") return 0;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function cleanChoice(value, allowed, fallback) {
    return allowed.includes(value) ? value : fallback;
  }

  function validateOperating(input) {
    const errors = [];
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      return { ok: false, errors: ["Owner inputs must be an object"] };
    }
    const audPerUsd = finiteAmount(input.audPerUsd);
    if (audPerUsd === null || audPerUsd < 0 || audPerUsd > 1000) {
      errors.push("audPerUsd must be zero or a positive number of AUD for one USD");
    }
    const sourceClubs = input.clubs && typeof input.clubs === "object" && !Array.isArray(input.clubs) ? input.clubs : {};
    Object.keys(sourceClubs).forEach((club) => {
      if (!CLUBS.includes(club)) errors.push(`Unknown club ${club}`);
    });
    let royalty = 0;
    const clubs = {};
    CLUBS.forEach((club) => {
      const source = sourceClubs[club] || {};
      const sourceLines = source.lines && typeof source.lines === "object" && !Array.isArray(source.lines) ? source.lines : {};
      Object.keys(sourceLines).forEach((key) => {
        if (!LINE_DEFS.some((line) => line.key === key)) errors.push(`${club} has an unknown line ${key}`);
      });
      const lines = {};
      LINE_DEFS.forEach((def) => {
        const raw = sourceLines[def.key] || {};
        const amount = finiteAmount(raw.amount);
        const prefix = `${club} ${def.label}`;
        if (amount === null || amount < 0) errors.push(`${prefix} amount must be zero or positive`);
        const frequency = cleanChoice(raw.frequency || def.frequency, ["weekly", "monthly"], def.frequency);
        if (raw.frequency && !["weekly", "monthly"].includes(raw.frequency)) {
          errors.push(`${prefix} frequency must be weekly or monthly`);
        }
        let gst = raw.gst || def.gst;
        if (def.key === "royalty") gst = "free";
        else if (raw.gst && !["inc", "ex", "free"].includes(raw.gst)) errors.push(`${prefix} gst must be inc, ex, or free`);
        gst = cleanChoice(gst, ["inc", "ex", "free"], def.gst);
        const line = {
          amount: amount === null ? 0 : amount,
          frequency,
          gst
        };
        if (def.currency) {
          if (raw.currency && String(raw.currency).toUpperCase() !== "USD") errors.push(`${prefix} currency must be USD`);
          line.currency = "USD";
        }
        if (def.percent) {
          const percent = finiteAmount(raw.percentOfRevenue);
          if (percent === null || percent < 0 || percent > 1) {
            errors.push(`${prefix} percentOfRevenue must be a share from 0 to 1`);
          }
          line.percentOfRevenue = percent === null ? 0 : percent;
        }
        if (def.key === "royalty") royalty += line.amount;
        lines[def.key] = line;
      });
      clubs[club] = {
        lines,
        subscriptions: cleanSubscriptions(source.subscriptions, errors, club)
      };
    });
    if (royalty > 0 && !(audPerUsd > 0)) errors.push("Royalty needs audPerUsd, the number of AUD for one USD");
    const recharges = cleanRecharges(input.recharges, errors);
    if (errors.length) return { ok: false, errors };
    return { ok: true, operating: { audPerUsd, clubs, recharges } };
  }

  function cleanSubscriptions(list, errors, club) {
    if (list == null) return [];
    if (!Array.isArray(list)) {
      errors.push(`${club} subscriptions must be a list`);
      return [];
    }
    if (list.length > 40) errors.push(`${club} has too many subscriptions`);
    return list.map((item, index) => {
      const label = String(item?.label || "").trim();
      const prefix = `${club} subscription ${index + 1}`;
      if (!label || label.length > 60) errors.push(`${prefix} needs a label of 1 to 60 characters`);
      const amount = finiteAmount(item?.amount);
      if (amount === null || amount < 0) errors.push(`${prefix} amount must be zero or positive`);
      if (item?.frequency && !["weekly", "monthly"].includes(item.frequency)) {
        errors.push(`${prefix} frequency must be weekly or monthly`);
      }
      if (item?.gst && !["inc", "ex", "free"].includes(item.gst)) errors.push(`${prefix} gst must be inc, ex, or free`);
      return {
        label,
        amount: amount === null ? 0 : amount,
        frequency: cleanChoice(item?.frequency || "monthly", ["weekly", "monthly"], "monthly"),
        gst: cleanChoice(item?.gst || "inc", ["inc", "ex", "free"], "inc")
      };
    });
  }

  function cleanRecharges(list, errors) {
    if (list == null) return [];
    if (!Array.isArray(list)) {
      errors.push("Recharges must be a list");
      return [];
    }
    if (list.length > 20) errors.push("Too many recharges");
    return list.map((item, index) => {
      const prefix = `Recharge ${index + 1}`;
      const label = String(item?.label || "").trim();
      if (!label || label.length > 60) errors.push(`${prefix} needs a label of 1 to 60 characters`);
      if (!CLUBS.includes(item?.fromClub) || !CLUBS.includes(item?.toClub)) {
        errors.push(`${prefix} must name two clubs`);
      } else if (item.fromClub === item.toClub) {
        errors.push(`${prefix} must move an amount between two different clubs`);
      }
      const amount = finiteAmount(item?.amount);
      if (amount === null || amount < 0) errors.push(`${prefix} amount must be zero or positive`);
      if (item?.frequency && !["weekly", "monthly"].includes(item.frequency)) {
        errors.push(`${prefix} frequency must be weekly or monthly`);
      }
      if (item?.gst && !["inc", "ex", "free"].includes(item.gst)) errors.push(`${prefix} gst must be inc, ex, or free`);
      return {
        label,
        fromClub: item?.fromClub,
        toClub: item?.toClub,
        amount: amount === null ? 0 : amount,
        frequency: cleanChoice(item?.frequency || "weekly", ["weekly", "monthly"], "weekly"),
        gst: cleanChoice(item?.gst || "inc", ["inc", "ex", "free"], "inc")
      };
    });
  }

  function exGst(amount, gst) {
    const value = Number(amount) || 0;
    return gst === "inc" ? value / GST_DIVISOR : value;
  }

  function periodRate(line, view, audPerUsd) {
    const net = exGst(line.amount, line.gst);
    const aud = line.currency === "USD" ? net * (Number(audPerUsd) || 0) : net;
    if (view === "monthly") return line.frequency === "weekly" ? aud * 52 / 12 : aud;
    return line.frequency === "monthly" ? aud * 12 / 52 : aud;
  }

  function weekBounds(week) {
    const dateTo = isoDate(week?.dateTo) || isoDate(week?.weekEnding);
    const dateFrom = isoDate(week?.dateFrom) || (dateTo ? addDays(dateTo, -6) : "");
    return { dateFrom, dateTo };
  }

  function monthBounds(month) {
    const match = /^(\d{4})-(\d{2})$/.exec(String(month || ""));
    if (!match) return null;
    const year = Number(match[1]);
    const monthNumber = Number(match[2]);
    if (monthNumber < 1 || monthNumber > 12) return null;
    const last = daysInMonth(year, monthNumber);
    return {
      year,
      month: monthNumber,
      start: `${match[1]}-${match[2]}-01`,
      end: `${match[1]}-${match[2]}-${String(last).padStart(2, "0")}`,
      days: last
    };
  }

  function weekShare(week, month) {
    const bounds = monthBounds(month);
    const weekRange = weekBounds(week);
    if (!bounds || !weekRange.dateFrom || !weekRange.dateTo) return { overlap: 0, share: 0 };
    const overlapStart = weekRange.dateFrom > bounds.start ? weekRange.dateFrom : bounds.start;
    const overlapEnd = weekRange.dateTo < bounds.end ? weekRange.dateTo : bounds.end;
    const overlap = countDays(overlapStart, overlapEnd);
    const length = countDays(weekRange.dateFrom, weekRange.dateTo) || 7;
    return { overlap, share: overlap ? overlap / length : 0 };
  }

  function monthsTouched(weeks) {
    const months = new Set();
    (weeks || []).forEach((week) => {
      const bounds = weekBounds(week);
      if (!bounds.dateFrom || !bounds.dateTo) return;
      let cursor = bounds.dateFrom;
      while (cursor <= bounds.dateTo) {
        months.add(cursor.slice(0, 7));
        cursor = addDays(cursor, 1);
      }
    });
    return [...months].sort((a, b) => b.localeCompare(a));
  }

  function pushLine(lines, line) {
    const existing = lines.find((item) => item.section === line.section && item.label === line.label);
    if (existing) {
      if (existing.missing || line.missing) {
        existing.missing = true;
        existing.partial = false;
        existing.amount = null;
      } else {
        existing.amount = round2(existing.amount + line.amount);
        if (line.partial) existing.partial = true;
      }
      return;
    }
    const next = {
      section: line.section,
      label: line.label,
      amount: line.missing ? null : round2(line.amount)
    };
    if (line.missing) next.missing = true;
    if (line.partial) next.partial = true;
    lines.push(next);
  }

  function percentOf(amount, revenue) {
    if (!revenue || amount == null || !Number.isFinite(amount)) return null;
    return round1(amount / revenue * 100);
  }

  function weekCoveredByPayRun(xeroClub, weekEnding, view, month) {
    return (xeroClub?.payRuns || []).some((run) => allocatePayRun(run).some((day) => {
      if (day.weekEnding !== weekEnding) return false;
      if (view === "monthly" && month && month !== "all" && day.date.slice(0, 7) !== month) return false;
      return true;
    }));
  }

  function coverageFor(xeroClub, weeks, view, month) {
    const selected = (weeks || []).filter((week) => view !== "monthly" || weekShare(week, month).overlap > 0);
    return {
      weeks: selected.length,
      pnl: selected.filter((week) => xeroClub?.weeks?.[week.weekEnding]).length,
      labour: selected.filter((week) => weekCoveredByPayRun(xeroClub, week.weekEnding, view, month)).length
    };
  }

  function coverageSentence(coverage) {
    if (!coverage?.weeks) return "";
    if (coverage.pnl >= coverage.weeks && coverage.labour >= coverage.weeks) return "";
    return `Xero P&L covers ${coverage.pnl} of ${coverage.weeks} selected weeks; Xero labour covers ${coverage.labour} of ${coverage.weeks} weeks`;
  }

  function coverageNotes(periods) {
    const list = (periods || []).filter((period) => period?.coverage);
    const lines = [];
    list.forEach((period) => {
      const text = coverageSentence(period.coverage);
      if (!text) return;
      lines.push(list.length > 1 ? `${period.club}: ${text}` : text);
    });
    if (list.length > 1) {
      const text = coverageSentence({
        weeks: list[0].coverage.weeks,
        pnl: Math.min(...list.map((period) => period.coverage.pnl)),
        labour: Math.min(...list.map((period) => period.coverage.labour))
      });
      if (text) lines.push(`All clubs: ${text}`);
    }
    return lines;
  }

  function buildClubPeriod({ club, operating, weeks, xeroClub, view, month }) {
    const selected = normaliseWeeks(weeks);
    if (!selected.length || !operating?.clubs) return null;
    if (view === "monthly") {
      const months = month && month !== "all" ? [month] : monthsTouched(selected);
      const parts = months
        .map((key) => buildSinglePeriod({ club, operating, weeks: selected, xeroClub, view: "monthly", month: key }))
        .filter(Boolean);
      if (!parts.length) return null;
      return parts.length === 1 ? parts[0] : combinePeriods(parts);
    }
    return buildSinglePeriod({ club, operating, weeks: selected, xeroClub, view: "weekly", month: "" });
  }

  function normaliseWeeks(weeks) {
    const byEnding = new Map();
    (weeks || []).forEach((week) => {
      const weekEnding = isoDate(week?.weekEnding);
      if (!weekEnding || byEnding.has(weekEnding)) return;
      const bounds = weekBounds({ ...week, weekEnding });
      byEnding.set(weekEnding, {
        weekEnding,
        dateFrom: bounds.dateFrom,
        dateTo: bounds.dateTo,
        dd: Number(week?.dd) || 0,
        pos: Number(week?.pos) || 0
      });
    });
    return [...byEnding.values()];
  }

  function buildSinglePeriod({ club, operating, weeks, xeroClub, view, month }) {
    const bounds = view === "monthly" ? monthBounds(month) : null;
    if (view === "monthly" && !bounds) return null;
    let membership = 0;
    let otherRevenue = 0;
    let includedDays = 0;
    const relevant = [];
    weeks.forEach((week) => {
      if (view !== "monthly") {
        membership += week.dd;
        otherRevenue += week.pos;
        relevant.push(week);
        return;
      }
      const share = weekShare(week, month);
      if (!share.overlap) return;
      membership += week.dd * share.share;
      otherRevenue += week.pos * share.share;
      includedDays += share.overlap;
      relevant.push(week);
    });
    if (view === "monthly" && !includedDays) return null;
    const factor = view === "monthly" ? Math.min(1, includedDays / bounds.days) : 1;
    const multiplier = view === "monthly" ? factor : weeks.length;
    membership = round2(membership);
    otherRevenue = round2(otherRevenue);
    const revenue = round2(membership + otherRevenue);
    const clubInput = operating.clubs[club] || { lines: {}, subscriptions: [] };
    const lines = [];
    LINE_DEFS.forEach((def) => {
      const source = clubInput.lines?.[def.key] || { amount: 0, frequency: def.frequency, gst: def.gst };
      let amount = periodRate(source, view, operating.audPerUsd) * multiplier;
      if (def.percent) amount += (Number(source.percentOfRevenue) || 0) * revenue;
      pushLine(lines, { section: "owner", label: def.label, amount });
    });
    (clubInput.subscriptions || []).forEach((subscription) => {
      pushLine(lines, {
        section: "owner",
        label: subscription.label,
        amount: periodRate(subscription, view, operating.audPerUsd) * multiplier
      });
    });

    const weekEndings = new Set(relevant.map((week) => week.weekEnding));
    let wages = 0;
    let superAmount = 0;
    (xeroClub?.payRuns || []).forEach((run) => {
      allocatePayRun(run).forEach((day) => {
        if (!weekEndings.has(day.weekEnding)) return;
        if (view === "monthly" && day.date.slice(0, 7) !== month) return;
        wages += day.wages;
        superAmount += day.super;
      });
    });
    let workersComp = 0;
    let personalTrainers = 0;
    const otherOpex = [];
    const otherIncome = [];
    relevant.forEach((week) => {
      const stored = xeroClub?.weeks?.[week.weekEnding];
      if (!stored) return;
      const share = view === "monthly" ? weekShare(week, month).share : 1;
      workersComp += (Number(stored.workersComp) || 0) * share;
      personalTrainers += (Number(stored.personalTrainers) || 0) * share;
      (stored.otherOpex || []).forEach((line) => pushNamed(otherOpex, line.name, (Number(line.amount) || 0) * share));
      (stored.otherIncome || []).forEach((line) => pushNamed(otherIncome, line.name, (Number(line.amount) || 0) * share));
    });
    const coverage = coverageFor(xeroClub, relevant, view, month);
    const labourMissing = coverage.weeks > 0 && coverage.labour === 0;
    const labourPartial = coverage.labour > 0 && coverage.labour < coverage.weeks;
    pushLine(lines, labourMissing
      ? { section: "labour", label: "Wages", missing: true }
      : { section: "labour", label: "Wages", amount: wages, partial: labourPartial });
    pushLine(lines, labourMissing
      ? { section: "labour", label: "Superannuation", missing: true }
      : { section: "labour", label: "Superannuation", amount: superAmount, partial: labourPartial });
    pushLine(lines, { section: "labour", label: "Workers compensation", amount: workersComp });
    pushLine(lines, { section: "trainers", label: "Personal trainers", amount: personalTrainers });
    (operating.recharges || []).forEach((recharge) => {
      const amount = periodRate(recharge, view, operating.audPerUsd) * multiplier;
      if (!amount) return;
      if (recharge.fromClub === club) pushLine(lines, { section: "recharge", label: recharge.label, amount: -amount });
      if (recharge.toClub === club) pushLine(lines, { section: "recharge", label: recharge.label, amount });
    });
    otherOpex
      .sort((a, b) => a.name.localeCompare(b.name))
      .forEach((line) => pushLine(lines, { section: "opex", label: line.name, amount: line.amount }));

    const warnings = [];
    if (!xeroClub) warnings.push("xero-missing");
    if (labourMissing) warnings.push("labour-missing");
    if (labourPartial) warnings.push("labour-partial");
    if (xeroClub && relevant.some((week) => !xeroClub.weeks?.[week.weekEnding])) warnings.push("xero-partial");

    return finishPeriod({
      club,
      view,
      month: view === "monthly" ? month : "",
      weekCount: view === "monthly" ? relevant.length : weeks.length,
      includedDays: view === "monthly" ? includedDays : weeks.length * 7,
      daysInMonth: view === "monthly" ? bounds.days : null,
      dayFactor: factor,
      membership,
      otherRevenue,
      revenue,
      lines,
      otherIncome: otherIncome
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((line) => ({ label: line.name, amount: round2(line.amount) })),
      warnings,
      labourMissing,
      labourPartial,
      coverage
    });
  }

  function finishPeriod(period) {
    const coverage = period.coverage;
    const wagesMissing = (period.lines || []).some((line) => line.section === "labour" && (line.label === "Wages" || line.label === "Superannuation") && line.missing);
    const labourMissing = wagesMissing || (coverage
      ? coverage.weeks > 0 && coverage.labour === 0
      : Boolean(period.labourMissing));
    const labourPartial = !labourMissing && (coverage
      ? coverage.labour > 0 && coverage.labour < coverage.weeks
      : Boolean(period.labourPartial));
    const labour = labourFromLines(period.lines, labourMissing);
    const expenses = round2(period.lines.reduce((sum, line) => sum + (Number.isFinite(line.amount) ? line.amount : 0), 0));
    const otherIncomeTotal = round2((period.otherIncome || []).reduce((sum, line) => sum + line.amount, 0));
    const netOperatingProfit = round2(period.revenue - expenses);
    return {
      ...period,
      labourBooked: labour.labourBooked,
      labourAdjusted: labour.labourAdjusted,
      labourMissing,
      labourPartial,
      labourBookedPct: percentOf(labour.labourBooked, period.revenue),
      labourAdjustedPct: percentOf(labour.labourAdjusted, period.revenue),
      netOperatingProfit,
      otherIncomeTotal,
      netAfterOtherIncome: round2(netOperatingProfit + otherIncomeTotal)
    };
  }

  function labourFromLines(lines, labourMissing) {
    const wagesMissing = (lines || []).some((line) => line.section === "labour" && (line.label === "Wages" || line.label === "Superannuation") && line.missing);
    if (labourMissing || wagesMissing) return { labourBooked: null, labourAdjusted: null };
    const amount = (label) => lines.find((line) => line.section === "labour" && line.label === label)?.amount || 0;
    const recharges = lines.filter((line) => line.section === "recharge").reduce((sum, line) => sum + line.amount, 0);
    const labourBooked = round2(amount("Wages") + amount("Superannuation") + amount("Workers compensation"));
    return {
      labourBooked,
      labourAdjusted: round2(labourBooked + recharges)
    };
  }

  function combinePeriods(parts) {
    const rows = (parts || []).filter(Boolean);
    if (!rows.length) return null;
    const merged = [];
    const income = [];
    rows.forEach((part) => {
      part.lines.forEach((line) => pushLine(merged, line));
      (part.otherIncome || []).forEach((line) => pushNamed(income, line.label, line.amount));
    });
    const lines = merged.filter((line) => line.section === "owner" || line.section === "labour" || line.section === "trainers" || Math.abs(line.amount) >= 0.005);
    const membership = round2(rows.reduce((sum, part) => sum + part.membership, 0));
    const otherRevenue = round2(rows.reduce((sum, part) => sum + part.otherRevenue, 0));
    const sameClub = rows.every((part) => part.club === rows[0].club);
    return finishPeriod({
      club: sameClub ? rows[0].club : "All clubs",
      view: rows[0].view,
      month: rows.every((part) => part.month === rows[0].month) ? rows[0].month : "",
      weekCount: Math.max(...rows.map((part) => part.weekCount || 0)),
      includedDays: Math.max(...rows.map((part) => part.includedDays || 0)),
      daysInMonth: rows[0].daysInMonth,
      dayFactor: rows[0].dayFactor,
      membership,
      otherRevenue,
      revenue: round2(membership + otherRevenue),
      lines,
      otherIncome: income.map((line) => ({ label: line.name, amount: round2(line.amount) })),
      warnings: [...new Set(rows.flatMap((part) => part.warnings || []))],
      coverage: {
        weeks: rows.reduce((sum, part) => sum + (part.coverage?.weeks || 0), 0),
        pnl: rows.reduce((sum, part) => sum + (part.coverage?.pnl || 0), 0),
        labour: rows.reduce((sum, part) => sum + (part.coverage?.labour || 0), 0)
      }
    });
  }

  function statementRows(period) {
    if (!period) return [];
    const revenue = period.revenue;
    const row = (label, amount, emphasis = "") => ({
      label,
      amount,
      pct: percentOf(amount, revenue),
      emphasis
    });
    const heading = (label) => ({ label, amount: null, pct: null, emphasis: "section" });
    const owners = period.lines.filter((line) => line.section === "owner");
    const labour = LABOUR_LABELS.map((label) => period.lines.find((line) => line.section === "labour" && line.label === label)).filter(Boolean);
    const labourRow = (line) => {
      if (line.missing) return { label: line.label, amount: null, pct: null, note: "Xero labour not stored yet" };
      const built = row(line.label, line.amount);
      return line.partial ? { ...built, partial: true } : built;
    };
    const labourPercent = (label, amount, pct) => ({
      label,
      amount,
      pct,
      partial: Boolean(period.labourPartial),
      emphasis: "footer"
    });
    const recharges = period.lines.filter((line) => line.section === "recharge");
    const trainers = period.lines.filter((line) => line.section === "trainers");
    const opex = period.lines.filter((line) => line.section === "opex");
    const totalExpenses = round2(period.lines.reduce((sum, line) => sum + (Number.isFinite(line.amount) ? line.amount : 0), 0));
    const rows = [
      heading("Revenue"),
      row("Membership (DD)", period.membership),
      row("Other (POS)", period.otherRevenue),
      row("Total revenue", revenue, "total"),
      heading("Operating expenses"),
      ...owners.map((line) => row(line.label, line.amount)),
      ...labour.map(labourRow),
      ...recharges.map((line) => row(line.label, line.amount)),
      ...trainers.map((line) => row(line.label, line.amount)),
      ...opex.map((line) => row(line.label, line.amount)),
      row("Total operating expenses", totalExpenses, "total"),
      row("Net operating profit", period.netOperatingProfit, "grand"),
      labourPercent("Labour % of revenue, as booked", period.labourBooked, period.labourBookedPct),
      labourPercent("Labour % of revenue, recharge-adjusted", period.labourAdjusted, period.labourAdjustedPct)
    ];
    if (period.otherIncome?.length) {
      rows.push(heading("Other income"));
      period.otherIncome.forEach((line) => rows.push(row(line.label, line.amount)));
      rows.push(row("Total other income", period.otherIncomeTotal, "total"));
      rows.push(row("Net profit after other income", period.netAfterOtherIncome, "grand"));
    }
    return rows;
  }

  return {
    CLUBS,
    LINE_DEFS,
    GST_DIVISOR,
    PAYRUN_LOOKBACK_WEEKS,
    defaultGst,
    round2,
    addDays,
    isoDate,
    latestCompletedWeek,
    MAX_PULL_WEEKS,
    weekWindows,
    coverageSentence,
    coverageNotes,
    payRunSince,
    parseXeroDate,
    payslipTotals,
    payRunNeedsDetail,
    normalisePayRun,
    allocatePayRun,
    parseProfitAndLoss,
    classifyAccount,
    sliceProfitAndLoss,
    mergeXeroStore,
    validateOperating,
    weekShare,
    monthsTouched,
    buildClubPeriod,
    combinePeriods,
    statementRows
  };
});
