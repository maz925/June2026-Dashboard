const CLUBS = ["Bankstown", "Wetherill Park", "580G", "Woolooware"];
const PUBLISHED_PATH = "member-metrics.json";
const PENDING_PREFIX = "member-metrics-pending";

function monthKeyFromHapana(value) {
  const match = String(value || "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return "";
  return `${match[3]}-${match[2].padStart(2, "0")}`;
}

function hapanaSortKey(value) {
  const match = String(value || "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return "";
  return `${match[3]}${match[2].padStart(2, "0")}${match[1].padStart(2, "0")}`;
}

function dataAsAtFromHapana(value) {
  const match = String(value || "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!match) return null;
  const day = match[1].padStart(2, "0");
  const month = match[2].padStart(2, "0");
  return `${match[3]}-${month}-${day}T00:00:00+11:00`;
}

function pendingStoragePath(window) {
  const month = window?.monthKey || monthKeyFromHapana(window?.dateFrom) || "unknown";
  return `${PENDING_PREFIX}-${month}.json`;
}

function stampPayloadClubs(payload) {
  if (!payload) return [];
  const monthKey = payload.monthKey || monthKeyFromHapana(payload.dateFrom) || monthKeyFromHapana(payload.dateTo);
  return (payload.clubs || []).filter((row) => row?.club).map((row) => ({
    ...row,
    dateFrom: row.dateFrom || payload.dateFrom || "",
    dateTo: row.dateTo || payload.dateTo || "",
    monthKey: row.monthKey || monthKeyFromHapana(row.dateTo) || monthKeyFromHapana(row.dateFrom) || monthKey
  }));
}

function clubsForMonth(payload, monthKey) {
  return stampPayloadClubs(payload).filter((row) => row.monthKey === monthKey);
}

function preferNewer(current, next) {
  if (!current) return next;
  const currentKey = hapanaSortKey(current.dateTo);
  const nextKey = hapanaSortKey(next.dateTo);
  if (!currentKey) return next;
  if (!nextKey) return current;
  return nextKey >= currentKey ? next : current;
}

function mergeClubRows(rows) {
  const byClub = new Map();
  for (const row of rows) {
    if (!row?.club) continue;
    byClub.set(row.club, preferNewer(byClub.get(row.club), row));
  }
  return CLUBS.map((club) => byClub.get(club)).filter(Boolean);
}

function qualityIssues(clubs) {
  return clubs
    .filter((row) => row.warning || row.fallback)
    .map((row) => ({
      club: row.club,
      warning: row.warning || "Only fallback active-member data was returned"
    }));
}

function oldestAsAt(clubs) {
  return clubs
    .map((row) => row.dateTo)
    .filter((value) => hapanaSortKey(value))
    .sort((a, b) => hapanaSortKey(a).localeCompare(hapanaSortKey(b)))[0] || "";
}

function assembleMemberSnapshot({ window, published, pending, newRows = [] }) {
  const monthKey = window.monthKey || monthKeyFromHapana(window.dateFrom);
  const stampedNew = newRows.filter((row) => row?.club).map((row) => ({
    ...row,
    dateFrom: row.dateFrom || window.dateFrom || "",
    dateTo: row.dateTo || window.dateTo || "",
    monthKey: row.monthKey || monthKeyFromHapana(row.dateTo) || monthKey
  })).filter((row) => row.monthKey === monthKey);

  const clubs = mergeClubRows([
    ...clubsForMonth(published, monthKey),
    ...clubsForMonth(pending, monthKey),
    ...stampedNew
  ]);
  const missingClubs = CLUBS.filter((club) => !clubs.some((row) => row.club === club));
  const issues = qualityIssues(clubs);
  const complete = missingClubs.length === 0 && issues.length === 0 && clubs.length === CLUBS.length;
  const asAt = oldestAsAt(clubs) || window.dateTo || "";

  return {
    clubs,
    missingClubs,
    qualityIssues: issues,
    complete,
    pending: !complete,
    replacesPublished: complete,
    storagePath: complete ? PUBLISHED_PATH : pendingStoragePath(window),
    pendingPath: pendingStoragePath(window),
    dateFrom: window.dateFrom || "",
    dateTo: asAt,
    monthKey,
    dataAsAt: dataAsAtFromHapana(asAt)
  };
}

module.exports = {
  CLUBS,
  PUBLISHED_PATH,
  assembleMemberSnapshot,
  clubsForMonth,
  dataAsAtFromHapana,
  monthKeyFromHapana,
  oldestAsAt,
  pendingStoragePath
};
