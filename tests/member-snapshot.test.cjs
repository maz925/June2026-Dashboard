const test = require("node:test");
const assert = require("node:assert/strict");
const {
  assembleMemberSnapshot,
  pendingStoragePath
} = require("../api/member-snapshot.js");

function club(name, dateTo, extra = {}) {
  return {
    club: name,
    dateFrom: "01/11/2026",
    dateTo,
    monthKey: "2026-11",
    activeMembers: 1000,
    ...extra
  };
}

function novemberSnapshot(dateTo, clubs) {
  return {
    monthKey: "2026-11",
    dateFrom: "01/11/2026",
    dateTo,
    clubs
  };
}

test("pending storage is keyed by month, not the as-at day", () => {
  assert.equal(pendingStoragePath({
    monthKey: "2026-11",
    dateFrom: "01/11/2026",
    dateTo: "14/11/2026"
  }), "member-metrics-pending-2026-11.json");
  assert.equal(pendingStoragePath({
    monthKey: "2026-11",
    dateFrom: "01/11/2026",
    dateTo: "28/11/2026"
  }), "member-metrics-pending-2026-11.json");
});

test("clubs refreshed on earlier days of the same month are carried forward", () => {
  const published = novemberSnapshot("13/11/2026", [
    club("Bankstown", "13/11/2026"),
    club("Wetherill Park", "13/11/2026"),
    club("580G", "13/11/2026"),
    club("Woolooware", "13/11/2026")
  ]);
  const pending = novemberSnapshot("14/11/2026", [
    club("Bankstown", "14/11/2026", { activeMembers: 1100 })
  ]);

  const snapshot = assembleMemberSnapshot({
    window: { dateFrom: "01/11/2026", dateTo: "15/11/2026", monthKey: "2026-11" },
    published,
    pending,
    newRows: [club("Wetherill Park", "15/11/2026", { activeMembers: 1200 })]
  });

  assert.equal(snapshot.clubs.length, 4);
  assert.equal(snapshot.clubs.find((row) => row.club === "Bankstown").dateTo, "14/11/2026");
  assert.equal(snapshot.clubs.find((row) => row.club === "Bankstown").activeMembers, 1100);
  assert.equal(snapshot.clubs.find((row) => row.club === "Wetherill Park").dateTo, "15/11/2026");
  assert.equal(snapshot.clubs.find((row) => row.club === "580G").dateTo, "13/11/2026");
  assert.equal(snapshot.dateTo, "13/11/2026");
  assert.equal(snapshot.dataAsAt, "2026-11-13T00:00:00+11:00");
  assert.equal(snapshot.complete, true);
  assert.equal(snapshot.storagePath, "member-metrics.json");
});

test("a month publishes only once all four clubs are present", () => {
  const windowFor = (day) => ({
    dateFrom: "01/11/2026",
    dateTo: `${String(day).padStart(2, "0")}/11/2026`,
    monthKey: "2026-11"
  });
  const names = ["Bankstown", "Wetherill Park", "580G", "Woolooware"];
  let pending = null;

  names.forEach((name, index) => {
    const day = 14 + index;
    const snapshot = assembleMemberSnapshot({
      window: windowFor(day),
      published: null,
      pending,
      newRows: [club(name, windowFor(day).dateTo)]
    });
    pending = {
      monthKey: "2026-11",
      dateFrom: "01/11/2026",
      dateTo: snapshot.dateTo,
      clubs: snapshot.clubs
    };
    if (index < 3) {
      assert.equal(snapshot.complete, false);
      assert.equal(snapshot.storagePath, "member-metrics-pending-2026-11.json");
      assert.equal(snapshot.replacesPublished, false);
      assert.equal(snapshot.clubs.length, index + 1);
    } else {
      assert.equal(snapshot.complete, true);
      assert.equal(snapshot.storagePath, "member-metrics.json");
      assert.deepEqual(snapshot.clubs.map((row) => row.club), names);
      assert.equal(snapshot.dateTo, "14/11/2026");
    }
  });
});

test("a quality warning blocks publish but still keeps the other clubs", () => {
  const snapshot = assembleMemberSnapshot({
    window: { dateFrom: "01/11/2026", dateTo: "16/11/2026", monthKey: "2026-11" },
    published: novemberSnapshot("15/11/2026", [
      club("Bankstown", "15/11/2026"),
      club("Wetherill Park", "15/11/2026"),
      club("580G", "15/11/2026"),
      club("Woolooware", "15/11/2026")
    ]),
    pending: null,
    newRows: [club("580G", "16/11/2026", { warning: "Suspended export failed" })]
  });

  assert.equal(snapshot.complete, false);
  assert.equal(snapshot.storagePath, "member-metrics-pending-2026-11.json");
  assert.equal(snapshot.clubs.length, 4);
  assert.equal(snapshot.qualityIssues[0].club, "580G");
});

test("month rollover starts a new month and does not replace the prior snapshot", () => {
  const october = {
    monthKey: "2026-10",
    dateFrom: "01/10/2026",
    dateTo: "31/10/2026",
    clubs: ["Bankstown", "Wetherill Park", "580G", "Woolooware"].map((name) => ({
      club: name,
      dateFrom: "01/10/2026",
      dateTo: "31/10/2026",
      monthKey: "2026-10",
      activeMembers: 900
    }))
  };

  const firstDay = assembleMemberSnapshot({
    window: { dateFrom: "01/11/2026", dateTo: "01/11/2026", monthKey: "2026-11" },
    published: october,
    pending: null,
    newRows: [club("Bankstown", "01/11/2026", { activeMembers: 1000 })]
  });

  assert.equal(firstDay.complete, false);
  assert.equal(firstDay.replacesPublished, false);
  assert.equal(firstDay.storagePath, "member-metrics-pending-2026-11.json");
  assert.deepEqual(firstDay.clubs.map((row) => row.club), ["Bankstown"]);
  assert.equal(firstDay.clubs[0].monthKey, "2026-11");
  assert.ok(!firstDay.clubs.some((row) => row.dateTo === "31/10/2026"));
});
