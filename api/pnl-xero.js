const { get, put } = require("@vercel/blob");
const { authoriseRead, authoriseMutation } = require("./access");
const operating = require("../pnl-operating");

const STORAGE_PATH = "pnl-xero.json";
const XERO_SCOPES = "accounting.reports.profitandloss.read payroll.payruns.read payroll.payslip.read";
const TOKEN_URL = "https://identity.xero.com/connect/token";
const XERO_CLUBS = [
  { club: "Bankstown", env: "BANKSTOWN" },
  { club: "Wetherill Park", env: "WETHERILL_PARK" },
  { club: "580G", env: "580G" },
  { club: "Woolooware", env: "WOOLOOWARE" }
];

async function handlePnlXero(request, response, deps = {}) {
  response.setHeader("Cache-Control", "private, no-store");
  response.setHeader("Vary", "Authorization");
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");

  if (request.method === "OPTIONS") {
    response.status(204).end();
    return;
  }
  if (!["GET", "POST"].includes(request.method)) {
    response.status(405).json({ error: "Only GET and POST are supported" });
    return;
  }

  const read = deps.get || get;
  const write = deps.put || put;
  const fetchImpl = deps.fetch || fetch;
  const allowRead = deps.authoriseRead || authoriseRead;
  const allowWrite = deps.authoriseMutation || authoriseMutation;
  const url = new URL(request.url || "/api/pnl-xero", `https://${request.headers?.host || "localhost"}`);

  try {
    if (request.method === "GET" && url.searchParams.get("stored") === "1") {
      if (!(await allowRead(request, response))) return;
      const stored = await readStored(read);
      response.status(200).json(stored || { version: "pnl-xero-v1", updated: null, clubs: {}, failures: [] });
      return;
    }

    if (!(await allowWrite(request, response))) return;
    const windows = operating.weekWindows(deps.now || new Date(), url.searchParams.get("weeks"), url.searchParams.get("skip"));
    const since = operating.payRunSince(windows);
    const clubs = {};
    const failures = [];
    const requested = clubFilter(url.searchParams);

    for (const entry of requested) {
      try {
        clubs[entry.club] = await pullClub({ entry, fetchImpl, windows, since });
      } catch (error) {
        failures.push({ club: entry.club, error: safeError(error) });
      }
    }

    const existing = await readStored(read);
    const payload = operating.mergeXeroStore(existing, {
      updated: new Date().toISOString(),
      clubs,
      failures
    });
    await write(STORAGE_PATH, JSON.stringify(payload), {
      access: "private",
      allowOverwrite: true,
      contentType: "application/json"
    });
    response.status(failures.length ? 207 : 200).json(summary(payload, windows));
  } catch (error) {
    response.status(error.statusCode || 500).json({ error: safeError(error) });
  }
}

function clubFilter(params) {
  const requested = params.get("club");
  if (!requested) return XERO_CLUBS;
  const wanted = requested.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return XERO_CLUBS.filter((entry) => entry.club.toLowerCase().replace(/[^a-z0-9]+/g, "") === wanted);
}

function credentialsFor(envName) {
  return {
    id: process.env[`XERO_${envName}_CLIENT_ID`] || "",
    secret: process.env[`XERO_${envName}_CLIENT_SECRET`] || ""
  };
}

async function pullClub({ entry, fetchImpl, windows, since }) {
  const credentials = credentialsFor(entry.env);
  if (!credentials.id || !credentials.secret) {
    throw new Error(`XERO_${entry.env}_CLIENT_ID and XERO_${entry.env}_CLIENT_SECRET are required`);
  }
  const token = await fetchToken(fetchImpl, credentials);
  const tenantId = await fetchTenant(fetchImpl, token);
  const payRuns = await fetchPayRuns(fetchImpl, { token, tenantId, since });
  const weeks = {};
  for (const window of windows) {
    const report = await xeroJson(
      fetchImpl,
      `https://api.xero.com/api.xro/2.0/Reports/ProfitAndLoss?fromDate=${window.dateFrom}&toDate=${window.dateTo}`,
      { token, tenantId }
    );
    weeks[window.weekEnding] = {
      dateFrom: window.dateFrom,
      dateTo: window.dateTo,
      ...operating.sliceProfitAndLoss(report)
    };
  }
  return { payRuns, weeks };
}

async function fetchToken(fetchImpl, credentials) {
  const response = await fetchImpl(TOKEN_URL, {
    method: "POST",
    headers: {
      Authorization: `Basic ${Buffer.from(`${credentials.id}:${credentials.secret}`).toString("base64")}`,
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json"
    },
    body: `grant_type=client_credentials&scope=${encodeURIComponent(XERO_SCOPES)}`
  });
  if (!response.ok) {
    const error = new Error(`Xero token request failed (${response.status})`);
    error.statusCode = 502;
    throw error;
  }
  const payload = await response.json();
  if (!payload.access_token) throw new Error("Xero token response had no access token");
  return payload.access_token;
}

async function fetchTenant(fetchImpl, token) {
  const rows = await xeroJson(fetchImpl, "https://api.xero.com/connections", { token });
  const tenantId = Array.isArray(rows) ? rows.find((row) => row?.tenantId)?.tenantId : "";
  if (!tenantId) throw new Error("Xero custom connection returned no organisation");
  return tenantId;
}

async function fetchPayRuns(fetchImpl, { token, tenantId, since }) {
  const [year, month, day] = since.split("-").map(Number);
  const where = `PayRunPeriodEndDate>=DateTime(${year},${month},${day})`;
  const filteredUrl = `https://api.xero.com/payroll.xro/1.0/PayRuns?where=${encodeURIComponent(where)}`;
  let listed = await xeroJson(fetchImpl, filteredUrl, { token, tenantId, allowStatuses: [400] });
  if (listed?.statusCode === 400) {
    listed = await xeroJson(fetchImpl, "https://api.xero.com/payroll.xro/1.0/PayRuns", { token, tenantId });
  }
  const runs = Array.isArray(listed?.PayRuns) ? listed.PayRuns : [];
  const posted = runs.filter((run) => String(run?.PayRunStatus || "").toUpperCase() === "POSTED");
  const detailed = [];
  for (const run of posted.slice(0, 40)) {
    if (!operating.payRunNeedsDetail(run)) {
      detailed.push(operating.normalisePayRun(run));
      continue;
    }
    const detail = await xeroJson(
      fetchImpl,
      `https://api.xero.com/payroll.xro/1.0/PayRuns/${encodeURIComponent(run.PayRunID)}`,
      { token, tenantId }
    );
    const full = (detail?.PayRuns || []).find((item) => item.PayRunID === run.PayRunID) || detail?.PayRuns?.[0] || run;
    detailed.push(operating.normalisePayRun(full));
  }
  if (posted.length > 40) {
    const error = new Error("Xero returned more pay runs than this pull stores");
    error.statusCode = 502;
    throw error;
  }
  return detailed.filter((run) => run.payRunId && run.status === "POSTED");
}

async function xeroJson(fetchImpl, url, { token, tenantId, allowStatuses = [] }) {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json"
  };
  if (tenantId) headers["Xero-Tenant-Id"] = tenantId;
  const response = await fetchImpl(url, { headers });
  if (!response.ok) {
    if (allowStatuses.includes(response.status)) return { statusCode: response.status };
    const error = new Error(`Xero request failed (${response.status})`);
    error.statusCode = 502;
    throw error;
  }
  return response.json();
}

function summary(payload, windows) {
  const clubs = Object.keys(payload.clubs || {});
  const payRuns = clubs.reduce((sum, club) => sum + (payload.clubs[club].payRuns || []).length, 0);
  return {
    stored: true,
    updated: payload.updated,
    clubs,
    weeksRequested: windows.length,
    payRuns,
    failures: payload.failures || []
  };
}

function safeError(error) {
  const message = String(error?.message || "Xero request failed");
  if (/bearer\s+\S+/i.test(message) || /basic\s+\S+/i.test(message)) return "Xero request failed";
  return message.slice(0, 180);
}

async function readStored(read) {
  const result = await read(STORAGE_PATH, { access: "private", useCache: false }).catch(() => null);
  if (!result) return null;
  if (result.clubs && typeof result.clubs === "object") return result;
  if (result.statusCode !== 200 || !result.stream) return null;
  return new Response(result.stream).json();
}

module.exports = handlePnlXero;
module.exports.handlePnlXero = handlePnlXero;
module.exports.STORAGE_PATH = STORAGE_PATH;
module.exports.XERO_CLUBS = XERO_CLUBS;
module.exports.XERO_SCOPES = XERO_SCOPES;
