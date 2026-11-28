const test = require("node:test");
const assert = require("node:assert/strict");
const { history, mergeRevenueHistory } = require("../api/revenue-history.js");

function row(club, weekEnding) {
  return history.rolling.find((item) => item.club === club && item.weekEnding === weekEnding);
}

test("missing 2025 weeks after 14 Sep are filled from the workbook on the Sunday Hapana key", () => {
  const weeks = [...new Set(history.rolling.filter((item) => item.weekEnding >= "2025-09-21" && item.weekEnding.startsWith("2025")).map((item) => item.weekEnding))].sort();
  assert.deepEqual(weeks, [
    "2025-09-21", "2025-09-28", "2025-10-05", "2025-10-12", "2025-10-19", "2025-10-26",
    "2025-11-02", "2025-11-09", "2025-11-16", "2025-11-23", "2025-11-30",
    "2025-12-07", "2025-12-14", "2025-12-21", "2025-12-28"
  ]);
  for (const week of weeks) {
    const clubs = history.rolling.filter((item) => item.weekEnding === week).map((item) => item.club).sort();
    assert.deepEqual(clubs, ["580G", "Bankstown", "Wetherill Park", "Woolooware"]);
  }
  // Workbook Thursday 20 Nov 2025 is the Monday-Sunday week ending 23 Nov 2025.
  // That is the prior week for the stored week ending 22 Nov 2026.
  const bankstown = row("Bankstown", "2025-11-23");
  assert.equal(bankstown.ddActual, 24842.63);
  assert.equal(bankstown.posActual, 1532.36);
  assert.equal(bankstown.dateFrom, "17/11/2025");
  assert.equal(bankstown.dateTo, "23/11/2025");
});

test("the June 2024 label and the early 2026 labels are not imported as those years", () => {
  assert.equal(history.rolling.some((item) => item.weekEnding === "2024-06-19"), false);
  assert.equal(history.rolling.some((item) => item.weekEnding.startsWith("2026-01")), false);
  assert.equal(history.rolling.some((item) => item.weekEnding === "2025-09-14"), false);
});

test("stored weeks win and workbook weeks only fill gaps", () => {
  const stored = [{ club: "Bankstown", weekEnding: "2025-11-23", ddActual: 1, posActual: 2 }];
  const merged = mergeRevenueHistory(stored, history.rolling);
  const bankstown = merged.filter((item) => item.club === "Bankstown" && item.weekEnding === "2025-11-23");
  assert.equal(bankstown.length, 1);
  assert.equal(bankstown[0].ddActual, 1);
  const added = merged.find((item) => item.club === "Woolooware" && item.weekEnding === "2025-11-23");
  assert.equal(added.ddActual, 13254.02);
  assert.equal(added.posActual, 369.01);
});

test("Woolooware 2024 is absent because the workbook has no 2024 rows for that club", () => {
  const woolooware2024 = history.rolling.filter((item) => item.club === "Woolooware" && item.weekEnding.startsWith("2024") && item.weekEnding < "2024-12-26");
  assert.equal(woolooware2024.length, 0);
  assert.equal(history.rolling.some((item) => item.fpActual !== undefined), false);
});
