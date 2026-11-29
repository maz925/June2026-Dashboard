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
    return {
      effectiveFrom: set.effectiveFrom,
      notes: set.notes || "",
      fixedCashWeekly: Number(costs.fixedCashWeekly),
      depreciationWeekly: Number(costs.depreciationWeekly),
      variablePct: Number(costs.variablePct)
    };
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
          clubs[club] = { fixedCashWeekly, depreciationWeekly, variablePct };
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
    validateCostModel
  };
});
