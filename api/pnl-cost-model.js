const { get, put } = require("@vercel/blob");
const { authoriseRead, verifyGoogleCredential } = require("./access");
const { validateCostModel } = require("../pnl-logic");
const { validateOperating } = require("../pnl-operating");
const { ADMIN_EMAILS, isPnlAdmin } = require("../pnl-admin");

const STORAGE_PATH = "pnl-cost-model.json";
const MAX_BODY_BYTES = 100000;

async function handlePnlCostModel(request, response, deps = {}) {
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
  const allowRead = deps.authoriseRead || authoriseRead;
  const verify = deps.verify || verifyGoogleCredential;

  try {
    if (request.method === "GET") {
      if (!(await allowRead(request, response))) return;
      const stored = await readStored(read);
      response.status(200).json(stored ? { loaded: true, ...stored } : { loaded: false, asAt: null, sourceNote: "", sets: [] });
      return;
    }

    const admin = await authoriseAdmin(request, response, verify);
    if (!admin) return;
    const body = await readJsonBody(request);
    const validated = validateCostModel(body);
    if (!validated.ok) {
      response.status(400).json({ error: validated.errors[0] || "Cost model is invalid" });
      return;
    }
    if (Object.prototype.hasOwnProperty.call(body, "operating") && body.operating != null) {
      const operating = validateOperating(body.operating);
      if (!operating.ok) {
        response.status(400).json({ error: operating.errors[0] || "Owner inputs are invalid" });
        return;
      }
      validated.model.operating = operating.operating;
    }
    await write(STORAGE_PATH, JSON.stringify(validated.model), {
      access: "private",
      allowOverwrite: true,
      contentType: "application/json"
    });
    response.status(200).json({
      stored: true,
      asAt: validated.model.asAt,
      sets: validated.model.sets.map((set) => set.effectiveFrom),
      operating: Boolean(validated.model.operating)
    });
  } catch (error) {
    const status = error.statusCode || 500;
    response.status(status).json({ error: status === 400 ? error.message : "Cost model could not be saved" });
  }
}

async function authoriseAdmin(request, response, verify) {
  if (!process.env.GOOGLE_CLIENT_ID) {
    response.status(503).json({ error: "Cost model updates require Google sign-in" });
    return null;
  }
  try {
    const payload = await verify(bearerToken(request));
    const email = String(payload?.email || "").trim().toLowerCase();
    if (!isPnlAdmin(email)) {
      response.status(403).json({ error: "Only the P&L admin can update the cost model" });
      return null;
    }
    return payload;
  } catch (error) {
    const expired = error?.message === "Google sign-in has expired";
    response.status(expired ? 401 : (error.statusCode || 401)).json({
      error: expired ? "Sign-in expired. Sign in again and retry." : "Sign in required"
    });
    return null;
  }
}

async function readStored(read) {
  const result = await read(STORAGE_PATH, { access: "private", useCache: false }).catch(() => null);
  if (!result) return null;
  if (result.model && typeof result.model === "object") return result.model;
  if (result.statusCode !== 200 || !result.stream) return null;
  return new Response(result.stream).json();
}

function bearerToken(request) {
  const header = request.headers?.authorization || request.headers?.Authorization || "";
  const match = String(header).match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : "";
}

async function readJsonBody(request) {
  if (request.body && typeof request.body === "object" && !Buffer.isBuffer(request.body)) return request.body;
  const chunks = [];
  let size = 0;
  if (!request[Symbol.asyncIterator]) return {};
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      const error = new Error("Cost model is too large");
      error.statusCode = 400;
      throw error;
    }
    chunks.push(buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch (error) {
    const invalid = new Error("Cost model must be JSON");
    invalid.statusCode = 400;
    throw invalid;
  }
}

module.exports = handlePnlCostModel;
module.exports.handlePnlCostModel = handlePnlCostModel;
module.exports.ADMIN_EMAILS = ADMIN_EMAILS;
module.exports.isPnlAdmin = isPnlAdmin;
module.exports.STORAGE_PATH = STORAGE_PATH;
