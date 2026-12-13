const test = require("node:test");
const assert = require("node:assert/strict");
const logic = require("../dashboard-logic.js");

test("period labels drop duplicate ranges and do not call a month a week", () => {
  const periods = logic.presentPeriods([
    { id: "a", label: "Week ending 8 Nov 2026", range: "2 Nov 2026 to 8 Nov 2026", dateFrom: "02/11/2026", dateTo: "08/11/2026", periodMode: "week" },
    { id: "b", label: "Custom 2 Nov 2026 to 8 Nov 2026", range: "2 Nov 2026 to 8 Nov 2026", dateFrom: "02/11/2026", dateTo: "08/11/2026", periodMode: "custom" },
    { id: "2026-08-31", label: "Week ending 31 Aug 2026", range: "1 Aug 2026 to 31 Aug 2026", dateFrom: "01/08/2026", dateTo: "31/08/2026" },
    { id: "c", label: "Custom 21 Sept 2026 to 4 Oct 2026", range: "21 Sept 2026 to 4 Oct 2026", dateFrom: "21/09/2026", dateTo: "04/10/2026" }
  ]);
  assert.equal(periods.length, 3);
  assert.equal(periods[0].label, "Week ending 8 Nov 2026");
  assert.equal(periods[1].label, "August 2026");
  assert.equal(periods[2].label, "21 Sep to 4 Oct 2026");
});

test("POS period labels distinguish a reporting week from a rolling range", () => {
  assert.equal(logic.posPeriodLabel("week"), "Week");
  assert.equal(logic.posPeriodLabel("custom"), "Custom period");
  assert.equal(logic.posPeriodLabel("rolling12Weeks"), "Rolling 12 weeks");
  assert.equal(logic.posPeriodLabel(undefined), "Rolling 12 weeks");
});

test("joined POS names are marked and a single fee name is left intact", () => {
  const joined = logic.productDisplay("Casual Adult 18+ Years (Casual Adult 18+ Years) Protein Shakes - Ultimate (Heel Hook)");
  assert.equal(joined.joined, true);
  assert.match(joined.name, /Casual Adult 18\+ Years \(Casual Adult 18\+ Years\) \+ Protein Shakes/);
  const fee = logic.productDisplay("Admin Fee (Admin Fee $75)");
  assert.equal(fee.joined, false);
  assert.equal(fee.name, "Admin Fee (Admin Fee $75)");
});

test("near-zero overlapping August weeks are annotated and pre-opening Woolooware is separate", () => {
  const notes = logic.suspiciousWeeks([
    { club: "Wetherill Park", weekEnding: "2026-07-30", dateFrom: "24/07/2026", dateTo: "30/07/2026", ddActual: 16383 },
    { club: "Wetherill Park", weekEnding: "2026-08-06", dateFrom: "31/07/2026", dateTo: "06/08/2026", ddActual: 2686 },
    { club: "Wetherill Park", weekEnding: "2026-08-09", dateFrom: "03/08/2026", dateTo: "09/08/2026", ddActual: 14420 },
    { club: "580G", weekEnding: "2026-07-16", dateFrom: "10/07/2026", dateTo: "16/07/2026", ddActual: 12089 },
    { club: "580G", weekEnding: "2026-07-23", dateFrom: "17/07/2026", dateTo: "23/07/2026", ddActual: 11426 },
    { club: "580G", weekEnding: "2026-07-30", dateFrom: "24/07/2026", dateTo: "30/07/2026", ddActual: 12216 },
    { club: "580G", weekEnding: "2026-08-06", dateFrom: "31/07/2026", dateTo: "06/08/2026", ddActual: 1945 },
    { club: "580G", weekEnding: "2026-08-09", dateFrom: "03/08/2026", dateTo: "09/08/2026", ddActual: 1695 },
    { club: "580G", weekEnding: "2026-08-16", dateFrom: "10/08/2026", dateTo: "16/08/2026", ddActual: 22390 },
    { club: "Woolooware", weekEnding: "2025-01-16", dateFrom: "10/01/2025", dateTo: "16/01/2025", ddActual: 0 },
    { club: "Woolooware", weekEnding: "2026-08-16", dateFrom: "10/08/2026", dateTo: "16/08/2026", ddActual: 10556 }
  ]);
  const flagged = notes.map((note) => `${note.club} ${note.weekEnding}`);
  assert.ok(flagged.includes("Wetherill Park 2026-08-06"));
  assert.ok(!flagged.includes("Wetherill Park 2026-08-09"));
  assert.ok(flagged.includes("580G 2026-08-06"));
  assert.ok(flagged.includes("580G 2026-08-09"));
  assert.match(notes.find((note) => note.club === "Woolooware").reason, /June 2025/);
});
