const { get, put } = require("@vercel/blob");
const { authoriseRead, authoriseMutation } = require("./access");
const {
  CLUBS,
  describeWeek,
  fieldsFromBody,
  mergeManualRecord,
  normaliseWeekStart
} = require("../fitness-manual-actuals-logic");

const VERSION = "fitness-manual-actuals-v3-2026-12-17";
const STORAGE_PATH = "fitness-manual-actuals.json";

async function handler(request, response, deps = {}) {
  const blobGet = deps.get || get;
  const blobPut = deps.put || put;
  const allowRead = deps.authoriseRead || authoriseRead;
  const allowWrite = deps.authoriseMutation || authoriseMutation;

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

  try {
    if (request.method === "GET") {
      if (!(await allowRead(request, response))) return;
      response.status(200).json(await loadStoredActuals(blobGet));
      return;
    }

    if (!(await allowWrite(request, response))) return;
    const body = await readJsonBody(request);
    const club = CLUBS.find((name) => name === body.club);
    const weekInput = body.weekStart == null ? "" : String(body.weekStart).trim();
    const week = weekInput ? describeWeek(normaliseWeekStart(weekInput)) : null;
    const period = week ? week.period : String(body.period || "").trim();
    if (!club) throw new Error("Choose a valid club before saving");
    if (!period) throw new Error("Choose a reporting period before saving");
    const fields = fieldsFromBody(body);

    const existing = await loadStoredActuals(blobGet);
    const key = `${period}::${club}`;
    const prior = existing.records?.[key];
    const updated = new Date().toISOString();
    const payload = {
      version: VERSION,
      updated,
      records: {
        ...(existing.records || {}),
        [key]: mergeManualRecord(prior, {
          period,
          periodLabel: body.periodLabel ? String(body.periodLabel) : (week?.label || ""),
          periodRange: body.periodRange ? String(body.periodRange) : (week?.range || ""),
          club,
          weekStart: week?.weekStart || "",
          weekEnding: week?.weekEnding || "",
          fields,
          updated
        })
      }
    };

    await blobPut(STORAGE_PATH, JSON.stringify(payload, null, 2), {
      access: "private",
      allowOverwrite: true,
      contentType: "application/json"
    });
    response.status(200).json({ ...payload, stored: true });
  } catch (error) {
    response.status(500).json({ error: errorText(error) });
  }
}

async function loadStoredActuals(blobGet) {
  const result = await blobGet(STORAGE_PATH, { access: "private", useCache: false }).catch(() => null);
  if (!result || result.statusCode !== 200 || !result.stream) {
    return { version: VERSION, updated: null, records: {} };
  }
  const payload = await new Response(result.stream).json();
  return {
    version: payload.version || VERSION,
    updated: payload.updated || null,
    records: payload.records || {}
  };
}

function assertWriteAccess(request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return;
  const url = new URL(request.url, `https://${request.headers.host || "localhost"}`);
  const auth = request.headers.authorization || request.headers.Authorization || "";
  if (auth === `Bearer ${secret}` || url.searchParams.get("secret") === secret) return;
  throw new Error("Not authorised to update coach invoices");
}

async function readJsonBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

function errorText(error) {
  if (!error) return "Unknown error";
  if (typeof error === "string") return error;
  return error.message || String(error);
}

module.exports = handler;
module.exports.handler = handler;
module.exports.VERSION = VERSION;
module.exports.STORAGE_PATH = STORAGE_PATH;
