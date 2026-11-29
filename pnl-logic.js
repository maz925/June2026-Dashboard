(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PnlLogic = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const CLUBS = ["Bankstown", "Wetherill Park", "580G", "Woolooware"];
  const BREAKEVEN_BAND = 0.02;

  function round2(value) {
    return Math.round((value + Number.EPSILON) * 100) / 100;
  }

  function round1(value) {
    return Math.round((value + Number.EPSILON) * 10) / 10;
  }

  function isoDate(value) {
    const text = String(value || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return "";
    const [year, month, day] = text.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return "";
    return text;
  }

  function finiteNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function costsFor(model, club, weekEnding) {
    const key = isoDate(weekEnding);
    const sets = Array.isArray(model?.sets) ? model.sets : [];
    const applicable = sets
      .filter((set) => isoDate(set.effectiveFrom) && set.effectiveFrom <= key)
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
    const set = applicable[0];
    const costs = set?.clubs?.[club];
    if (!set || !costs) return null;
    const resolved = {
      effectiveFrom: set.effectiveFrom,
      notes: set.notes || "",
      fixedCashWeekly: Number(costs.fixedCashWeekly),
      depreciationWeekly: Number(costs.depreciationWeekly),
      variablePct: Number(costs.variablePct)
    };
    if (Array.isArray(costs.lines)) resolved.lines = costs.lines;
    return resolved;
  }

  function resolveLines(costs) {
    if (Array.isArray(costs?.lines) && costs.lines.length) return costs.lines;
    const lines = [
      { section: "cogs", label: "Variable costs", type: "variable", pct: Number(costs?.variablePct) || 0 },
      { section: "opex", label: "Fixed operating costs", type: "fixed", weekly: Number(costs?.fixedCashWeekly) || 0 }
    ];
    if (Number(costs?.depreciationWeekly)) {
      lines.push({ section: "depreciation", label: "Depreciation", type: "fixed", weekly: Number(costs.depreciationWeekly) });
    }
    return lines;
  }

  function financialYearStart(weekEnding) {
    const match = String(weekEnding || "").match(/^(\d{4})-(\d{2})-/);
    if (!match) return "";
    const year = Number(match[1]);
    const month = Number(match[2]);
    const startYear = month >= 7 ? year : year - 1;
    return `${startYear}-07-01`;
  }

  const WEEK_FILTERS = ["week", "4", "12", "26", "fytd", "all"];

  function normaliseWeekFilter(value) {
    return WEEK_FILTERS.includes(value) ? value : "12";
  }

  function periodWeekEndings(weekEndings, period) {
    const endings = [...new Set(weekEndings.filter(Boolean))].sort((a, b) => String(b).localeCompare(String(a)));
    if (!endings.length) return [];
    const selected = normaliseWeekFilter(period);
    if (selected === "all") return endings;
    if (selected === "fytd") {
      const start = financialYearStart(endings[0]);
      return endings.filter((week) => week >= start);
    }
    const count = selected === "week" ? 1 : Number(selected);
    return endings.slice(0, count);
  }

  function lineAmount(line, revenue, weekCount) {
    if (line.type === "variable") return round2(Number(line.pct) * revenue);
    return round2(Number(line.weekly) * weekCount);
  }

  function clubPeriod(costs, weeks) {
    const rows = weeks || [];
    const membership = round2(rows.reduce((sum, week) => sum + Number(week.dd || 0), 0));
    const merchandise = round2(rows.reduce((sum, week) => sum + Number(week.pos || 0), 0));
    const revenue = round2(membership + merchandise);
    const lines = resolveLines(costs).map((line) => ({
      section: line.section,
      label: line.label,
      type: line.type,
      amount: lineAmount(line, revenue, rows.length)
    }));
    const variable = Number(costs?.variablePct);
    const breakevenFor = (weeklyCosts) => variable >= 0 && variable < 1
      ? round2(rows.length * weeklyCosts / (1 - variable))
      : null;
    return {
      weekCount: rows.length,
      membership,
      merchandise,
      revenue,
      lines,
      cashBreakeven: breakevenFor(Number(costs.fixedCashWeekly)),
      accountingBreakeven: breakevenFor(Number(costs.fixedCashWeekly) + Number(costs.depreciationWeekly))
    };
  }

  function combinePeriods(parts, options = {}) {
    const rows = (parts || []).filter((part) => part && part.weekCount);
    if (!rows.length) return null;
    const total = (key) => round2(rows.reduce((sum, part) => sum + Number(part[key] || 0), 0));
    const merged = new Map();
    rows.forEach((part) => {
      part.lines.forEach((line) => {
        const key = `${line.section}|${line.label}|${line.type}`;
        const current = merged.get(key) || { ...line, amount: 0 };
        current.amount = round2(current.amount + line.amount);
        merged.set(key, current);
      });
    });
    return {
      weekCount: options.weekCount || Math.max(...rows.map((part) => part.weekCount)),
      membership: total("membership"),
      merchandise: total("merchandise"),
      revenue: total("revenue"),
      lines: [...merged.values()],
      cashBreakeven: total("cashBreakeven"),
      accountingBreakeven: total("accountingBreakeven")
    };
  }

  function niceStep(span) {
    const safe = Math.abs(span) || 1;
    const rough = safe / 4;
    const power = Math.pow(10, Math.floor(Math.log10(rough)));
    const fraction = rough / power;
    const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10;
    return nice * power;
  }

  function chartDomain(values, { anchorZero = false, padRatio = 0.1 } = {}) {
    const nums = (values || []).map(Number).filter(Number.isFinite);
    if (!nums.length) return { min: 0, max: 1, step: 1, ticks: [0, 1], breaksAxis: false };
    let low = Math.min(...nums);
    let high = Math.max(...nums);
    if (anchorZero) {
      low = Math.min(0, low);
      high = Math.max(0, high);
    }
    const span = high - low || Math.max(Math.abs(high), 1);
    const pad = span * padRatio;
    if (anchorZero) {
      if (low < 0) low -= pad;
      if (high > 0) high += pad;
      low = Math.min(0, low);
      high = Math.max(0, high);
    } else {
      low -= pad;
      high += pad;
    }
    const step = niceStep(high - low);
    const min = Math.floor((low + Number.EPSILON) / step) * step;
    const max = Math.ceil((high - Number.EPSILON) / step) * step;
    const count = Math.max(1, Math.round((max - min) / step));
    const ticks = Array.from({ length: count + 1 }, (_, index) => Math.round((min + index * step) * 100) / 100);
    return {
      min: ticks[0],
      max: ticks[ticks.length - 1],
      step,
      ticks,
      breaksAxis: !anchorZero && ticks[0] > 0
    };
  }

  function shareOf(amount, revenue) {
    if (!revenue) return null;
    return round1(amount / revenue * 100);
  }

  function statementTable(period) {
    if (!period) return [];
    const revenue = period.revenue;
    const amountRow = (label, amount, emphasis = "") => ({
      label,
      amount,
      pct: shareOf(amount, revenue),
      emphasis
    });
    const heading = (label) => ({ label, amount: null, pct: null, emphasis: "section" });
    const cogs = period.lines.filter((line) => line.section === "cogs");
    const opex = period.lines.filter((line) => line.section === "opex");
    const depreciation = period.lines.filter((line) => line.section === "depreciation");
    const totalCogs = round2(cogs.reduce((sum, line) => sum + line.amount, 0));
    const gross = round2(revenue - totalCogs);
    const totalOpex = round2(opex.reduce((sum, line) => sum + line.amount, 0));
    const ebitda = round2(gross - totalOpex);
    const showDepreciation = depreciation.length > 0;
    const totalDepreciation = round2(depreciation.reduce((sum, line) => sum + line.amount, 0));
    const net = round2(ebitda - totalDepreciation);
    const breakeven = showDepreciation ? period.accountingBreakeven : period.cashBreakeven;
    const gap = breakeven === null ? null : round2(revenue - breakeven);
    return [
      heading("Revenue"),
      amountRow("Membership (DD)", period.membership),
      amountRow("Merchandise & POS", period.merchandise),
      amountRow("Total revenue", revenue, "total"),
      heading("Less: cost of sales"),
      ...cogs.map((line) => amountRow(line.label, line.amount)),
      amountRow("Total cost of sales", totalCogs, "total"),
      amountRow("Gross profit", gross, "total"),
      heading("Less: operating expenses"),
      ...opex.map((line) => amountRow(line.label, line.amount)),
      amountRow("Total operating expenses", totalOpex, "total"),
      ...(showDepreciation ? [
        amountRow("EBITDA / cash profit", ebitda, "total"),
        heading("Less: depreciation"),
        ...depreciation.map((line) => amountRow(line.label, line.amount)),
        amountRow("Net profit / (loss)", net, "grand")
      ] : [
        amountRow("Net operating profit", ebitda, "grand")
      ]),
      amountRow("Breakeven revenue", breakeven, "footer"),
      amountRow("Actual minus breakeven", gap, "footer")
    ];
  }

  function statusFor(revenue, breakeven) {
    if (!Number.isFinite(revenue) || !(breakeven > 0)) return { level: "pending", label: "No breakeven" };
    const ratio = revenue / breakeven;
    if (ratio < 1 - BREAKEVEN_BAND) return { level: "red", label: "Loss" };
    if (ratio > 1 + BREAKEVEN_BAND) return { level: "green", label: "Profit" };
    return { level: "amber", label: "Breakeven" };
  }

  function weekResult({ revenue, fixedCashWeekly, depreciationWeekly, variablePct }) {
    const sales = finiteNumber(revenue);
    const fixed = finiteNumber(fixedCashWeekly);
    const depreciation = finiteNumber(depreciationWeekly);
    const variable = finiteNumber(variablePct);
    if (sales === null || fixed === null || depreciation === null || variable === null) return null;
    if (sales < 0 || fixed < 0 || depreciation < 0 || variable < 0 || variable >= 1) return null;
    const variableCosts = round2(sales * variable);
    const cashProfit = round2(sales - variableCosts - fixed);
    const netProfit = round2(cashProfit - depreciation);
    const cashBreakeven = round2(fixed / (1 - variable));
    const accountingBreakeven = round2((fixed + depreciation) / (1 - variable));
    return {
      revenue: round2(sales),
      variableCosts,
      fixedCashWeekly: round2(fixed),
      depreciationWeekly: round2(depreciation),
      variablePct: variable,
      cashProfit,
      netProfit,
      cashBreakeven,
      accountingBreakeven,
      cashGap: round2(sales - cashBreakeven),
      accountingGap: round2(sales - accountingBreakeven),
      status: statusFor(sales, accountingBreakeven)
    };
  }

  function portfolioWeek(results) {
    const rows = (results || []).filter(Boolean);
    if (!rows.length) return null;
    const total = (key) => round2(rows.reduce((sum, row) => sum + Number(row[key] || 0), 0));
    const revenue = total("revenue");
    const accountingBreakeven = total("accountingBreakeven");
    const cashBreakeven = total("cashBreakeven");
    return {
      clubs: rows.length,
      revenue,
      variableCosts: total("variableCosts"),
      fixedCashWeekly: total("fixedCashWeekly"),
      depreciationWeekly: total("depreciationWeekly"),
      cashProfit: total("cashProfit"),
      netProfit: total("netProfit"),
      cashBreakeven,
      accountingBreakeven,
      cashGap: round2(revenue - cashBreakeven),
      accountingGap: round2(revenue - accountingBreakeven),
      status: statusFor(revenue, accountingBreakeven)
    };
  }

  function summarise(weeks) {
    const rows = (weeks || []).filter(Boolean);
    const windowFor = (count) => {
      const slice = rows.slice(0, count);
      const total = (key) => round2(slice.reduce((sum, row) => sum + Number(row[key] || 0), 0));
      return {
        weeks: slice.length,
        revenue: total("revenue"),
        cashProfit: total("cashProfit"),
        netProfit: total("netProfit"),
        accountingGap: total("accountingGap")
      };
    };
    return {
      last: rows[0] || null,
      four: windowFor(4),
      twelve: windowFor(12)
    };
  }

  function targetComparison(breakeven, targets) {
    if (!(breakeven > 0) || !targets) return null;
    const share = (value) => Number.isFinite(Number(value)) ? round1(Number(value) / breakeven * 100) : null;
    return {
      floor: targets.floor,
      target1: targets.target1,
      target2: targets.target2,
      floorShare: share(targets.floor),
      target1Share: share(targets.target1),
      target2Share: share(targets.target2)
    };
  }

  function cleanLines(club, lines, totals, errors) {
    if (!Array.isArray(lines)) {
      errors.push(`${club} lines must be an array`);
      return null;
    }
    const cleaned = [];
    lines.forEach((line, index) => {
      const section = line?.section;
      const type = line?.type;
      const label = String(line?.label || "").trim();
      const prefix = `${club} lines[${index}]`;
      if (!["cogs", "opex", "depreciation"].includes(section)) errors.push(`${prefix}.section is invalid`);
      if (!["fixed", "variable"].includes(type)) errors.push(`${prefix}.type is invalid`);
      if (!label || label.length > 40) errors.push(`${prefix}.label must be 1 to 40 characters`);
      if (section === "depreciation" && type !== "fixed") errors.push(`${prefix} depreciation must be a fixed weekly amount`);
      if (type === "fixed") {
        const weekly = finiteNumber(line?.weekly);
        if (weekly === null || weekly < 0) errors.push(`${prefix}.weekly must be zero or a positive amount`);
        else if (label && ["cogs", "opex", "depreciation"].includes(section)) cleaned.push({ section, label, type, weekly });
      } else if (type === "variable") {
        const pct = finiteNumber(line?.pct);
        if (pct === null || pct < 0 || pct > 1) errors.push(`${prefix}.pct must be a share from 0 to 1`);
        else if (label && ["cogs", "opex"].includes(section)) cleaned.push({ section, label, type, pct });
      }
    });
    if (errors.some((error) => error.startsWith(`${club} lines`))) return null;
    const fixedSum = cleaned
      .filter((line) => line.type === "fixed" && line.section !== "depreciation")
      .reduce((sum, line) => sum + line.weekly, 0);
    const depreciationSum = cleaned
      .filter((line) => line.section === "depreciation")
      .reduce((sum, line) => sum + line.weekly, 0);
    const pctSum = cleaned
      .filter((line) => line.type === "variable")
      .reduce((sum, line) => sum + line.pct, 0);
    if (Math.abs(fixedSum - totals.fixedCashWeekly) > 1) errors.push(`${club} fixed lines must sum to fixedCashWeekly`);
    if (Math.abs(depreciationSum - totals.depreciationWeekly) > 1) errors.push(`${club} depreciation lines must sum to depreciationWeekly`);
    if (Math.abs(pctSum - totals.variablePct) > 0.001) errors.push(`${club} variable lines must sum to variablePct`);
    return errors.some((error) => error.startsWith(club)) ? null : cleaned;
  }

  function validateCostModel(input) {
    const errors = [];
    if (!input || typeof input !== "object" || Array.isArray(input)) errors.push("Cost model must be an object");
    const asAt = isoDate(input?.asAt);
    if (!asAt) errors.push("asAt must be a YYYY-MM-DD date");
    const sets = Array.isArray(input?.sets) ? input.sets : null;
    if (!sets?.length) errors.push("sets must contain at least one effective period");
    const cleanSets = [];
    (sets || []).forEach((set, index) => {
      const effectiveFrom = isoDate(set?.effectiveFrom);
      if (!effectiveFrom) errors.push(`sets[${index}].effectiveFrom must be a YYYY-MM-DD date`);
      const notes = set?.notes == null ? "" : String(set.notes);
      if (notes.length > 500) errors.push(`sets[${index}].notes is too long`);
      const clubs = {};
      CLUBS.forEach((club) => {
        const costs = set?.clubs?.[club];
        const fixedCashWeekly = finiteNumber(costs?.fixedCashWeekly);
        const depreciationWeekly = finiteNumber(costs?.depreciationWeekly);
        const variablePct = finiteNumber(costs?.variablePct);
        if (fixedCashWeekly === null || fixedCashWeekly < 0) errors.push(`${club} fixedCashWeekly must be zero or a positive amount`);
        if (depreciationWeekly === null || depreciationWeekly < 0) errors.push(`${club} depreciationWeekly must be zero or a positive amount`);
        if (variablePct === null || variablePct < 0 || variablePct >= 1) errors.push(`${club} variablePct must be a share from 0 up to, but not including, 1`);
        if (fixedCashWeekly !== null && depreciationWeekly !== null && variablePct !== null && variablePct >= 0 && variablePct < 1) {
          const clubCosts = { fixedCashWeekly, depreciationWeekly, variablePct };
          if (costs.lines != null) {
            const lines = cleanLines(club, costs.lines, clubCosts, errors);
            if (lines) clubCosts.lines = lines;
          }
          clubs[club] = clubCosts;
        }
      });
      if (effectiveFrom) cleanSets.push({ effectiveFrom, notes, clubs });
    });
    const sourceNote = input?.sourceNote == null ? "" : String(input.sourceNote);
    if (sourceNote.length > 500) errors.push("sourceNote is too long");
    if (errors.length) return { ok: false, errors };
    return {
      ok: true,
      model: {
        asAt,
        sourceNote,
        sets: cleanSets
      }
    };
  }

  return {
    CLUBS,
    BREAKEVEN_BAND,
    round2,
    costsFor,
    statusFor,
    weekResult,
    portfolioWeek,
    summarise,
    targetComparison,
    validateCostModel,
    resolveLines,
    WEEK_FILTERS,
    normaliseWeekFilter,
    financialYearStart,
    periodWeekEndings,
    clubPeriod,
    combinePeriods,
    statementTable,
    chartDomain
  };
});
