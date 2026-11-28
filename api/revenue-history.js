const history = require("../revenue-history.json");

function historyKey(row) {
  return `${row.club}|${row.weekEnding}`;
}

// Stored Hapana rows win. Workbook rows fill club-weeks the blob does not have.
function mergeRevenueHistory(rolling, extra = history.rolling) {
  const seen = new Set((rolling || []).filter((row) => row?.club && row?.weekEnding).map(historyKey));
  const merged = [...(rolling || [])];
  for (const row of extra || []) {
    const key = historyKey(row);
    if (!row?.club || !row?.weekEnding || seen.has(key)) continue;
    seen.add(key);
    merged.push(row);
  }
  return merged;
}

module.exports = {
  history,
  mergeRevenueHistory
};
