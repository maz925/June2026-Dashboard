(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DDTargets = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  // Weekly direct-debit targets, ex GST. Add a new object when the quarter rolls.
  // A week uses the latest set whose effectiveFrom is on or before that week ending.
  // Weeks earlier than the first set still use that first set, so the board is never without a DD target.
  const DD_TARGET_SETS = [
    {
      effectiveFrom: "2026-11-30",
      label: "Effective 30 Nov 2026",
      clubs: {
        Bankstown: { floor: 19000, target1: 20900, target2: 22800 },
        "Wetherill Park": { floor: 16900, target1: 18600, target2: 20300 },
        "580G": { floor: 12400, target1: 13700, target2: 14900 },
        Woolooware: { floor: 9300, target1: 10300, target2: 11200 }
      }
    }
  ];

  function forWeek(weekEnding, sets = DD_TARGET_SETS) {
    const key = String(weekEnding || "").slice(0, 10);
    const applicable = sets
      .filter((set) => set.effectiveFrom <= key)
      .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
    return applicable[0] || [...sets].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))[0] || null;
  }

  function forClub(club, weekEnding, sets) {
    return forWeek(weekEnding, sets)?.clubs?.[club] || null;
  }

  function tier(actual, targets) {
    if (!targets || actual === null || actual === undefined || actual === "" || !Number.isFinite(Number(actual))) {
      return { level: "pending", label: "No DD actual", gapToTarget1: null };
    }
    const value = Number(actual);
    const gapToTarget1 = Math.round((value - targets.target1) * 100) / 100;
    if (value >= targets.target2) return { level: "gold", label: "Stretch hit", gapToTarget1 };
    if (value >= targets.target1) return { level: "green", label: "Target 1 met", gapToTarget1 };
    if (value >= targets.floor) return { level: "amber", label: "Floor met", gapToTarget1 };
    return { level: "red", label: "Below floor", gapToTarget1 };
  }

  function linesForClub(club, weekEnding) {
    const targets = forClub(club, weekEnding);
    if (!targets) return [];
    return [
      { value: targets.floor, label: "Floor", dash: "6 4", color: "#7a4e00", dark: "#f6c56a" },
      { value: targets.target1, label: "Target 1", dash: "", color: "#0c6b3c", dark: "#7dcea0" },
      { value: targets.target2, label: "Target 2", dash: "2 3", color: "#8a6a00", dark: "#f3d27a" }
    ];
  }

  return {
    DD_TARGET_SETS,
    forWeek,
    forClub,
    tier,
    linesForClub
  };
});
