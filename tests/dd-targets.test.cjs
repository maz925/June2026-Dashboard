const test = require("node:test");
const assert = require("node:assert/strict");
const targets = require("../dd-targets.js");
const logic = require("../dashboard-logic.js");

const clubs = {
  Bankstown: { floor: 19000, target1: 20900, target2: 22800 },
  "Wetherill Park": { floor: 16900, target1: 18600, target2: 20300 },
  "580G": { floor: 12400, target1: 13700, target2: 14900 },
  Woolooware: { floor: 9300, target1: 10300, target2: 11200 }
};

test("the 30 Nov 2026 set is the only weekly DD config and matches the agreed ex GST amounts", () => {
  assert.equal(targets.DD_TARGET_SETS.length, 1);
  assert.equal(targets.DD_TARGET_SETS[0].effectiveFrom, "2026-11-30");
  for (const [club, expected] of Object.entries(clubs)) {
    assert.deepEqual(targets.forClub(club, "2026-11-30"), expected);
  }
});

test("a week uses the latest set on or before its week ending, and earlier weeks use the first set", () => {
  const later = {
    effectiveFrom: "2027-03-01",
    clubs: { Bankstown: { floor: 1, target1: 2, target2: 3 } }
  };
  const sets = [...targets.DD_TARGET_SETS, later];
  assert.equal(targets.forWeek("2026-11-22", sets).effectiveFrom, "2026-11-30");
  assert.equal(targets.forWeek("2026-11-30", sets).effectiveFrom, "2026-11-30");
  assert.equal(targets.forWeek("2027-02-22", sets).effectiveFrom, "2026-11-30");
  assert.equal(targets.forWeek("2027-03-01", sets).effectiveFrom, "2027-03-01");
  assert.deepEqual(targets.forClub("Bankstown", "2027-03-08", sets), later.clubs.Bankstown);
});

test("DD tier boundaries are floor, target 1 and target 2, and the gap is versus target 1", () => {
  const bankstown = clubs.Bankstown;
  assert.deepEqual(targets.tier(18999.99, bankstown), { level: "red", label: "Below floor", gapToTarget1: -1900.01 });
  assert.equal(targets.tier(19000, bankstown).level, "amber");
  assert.equal(targets.tier(19000, bankstown).label, "Floor met");
  assert.equal(targets.tier(20899.99, bankstown).level, "amber");
  assert.equal(targets.tier(20900, bankstown).level, "green");
  assert.equal(targets.tier(20900, bankstown).label, "Target 1 met");
  assert.equal(targets.tier(22799.99, bankstown).level, "green");
  const stretch = targets.tier(22800, bankstown);
  assert.equal(stretch.level, "gold");
  assert.equal(stretch.label, "Stretch hit");
  assert.equal(stretch.gapToTarget1, 1900);
  assert.equal(targets.tier(null, bankstown).level, "pending");
});

test("graph guides are named Floor, Target 1 and Target 2, with the floor dashed", () => {
  const lines = targets.linesForClub("Woolooware", "2026-12-06");
  assert.deepEqual(lines.map((line) => [line.label, line.value, line.dash]), [
    ["Floor", 9300, "6 4"],
    ["Target 1", 10300, ""],
    ["Target 2", 11200, "2 3"]
  ]);
});

test("status text names the DD tier and POS separately, including Stretch hit", () => {
  const stretch = logic.assessPerformance({
    ddActual: 22800,
    ddLevel: "gold",
    ddLabel: "Stretch hit",
    posPercent: 14.4,
    targetPercent: 8,
    stretchPOSPercent: 13.6
  });
  assert.equal(stretch.status, "gold");
  assert.equal(stretch.badge, "Stretch hit");
  assert.equal(stretch.posMiss, false);
  assert.equal(stretch.aboveStretch, true);
  assert.deepEqual(stretch.missed, []);

  const floor = logic.assessPerformance({
    ddActual: 19000,
    ddLevel: "amber",
    ddLabel: "Floor met",
    posPercent: 9,
    targetPercent: 8
  });
  assert.equal(floor.status, "amber");
  assert.equal(floor.badge, "Floor met");
  assert.deepEqual(floor.missed, ["DD"]);

  const both = logic.assessPerformance({
    ddActual: 100,
    ddLevel: "red",
    ddLabel: "Below floor",
    posPercent: 2,
    targetPercent: 8
  });
  assert.equal(both.status, "red");
  assert.equal(both.badge, "Below floor · POS");
  assert.deepEqual(both.missed, ["DD", "POS"]);

  const posOnly = logic.assessPerformance({
    ddActual: 20900,
    ddLevel: "green",
    ddLabel: "Target 1 met",
    posPercent: 6,
    targetPercent: 8.3,
    stretchPOSPercent: 16.3
  });
  assert.equal(posOnly.status, "green");
  assert.equal(posOnly.badge, "Target 1 met · POS");
  assert.equal(posOnly.aboveStretch, false);
  assert.deepEqual(posOnly.missed, ["POS"]);
  assert.equal(posOnly.gapLabel, "DD gap vs Target 1");
});
