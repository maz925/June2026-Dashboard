const crypto = require("crypto");
const { get } = require("@vercel/blob");
const { CLUBS, clubsForMonth, pendingStoragePath } = require("./member-snapshot");

const WEEKLY_PATH = "weekly-revenue.json";
const FITNESS_PATH = "fitness-metrics.json";
const POS_PATH = "pos-metrics.json";
const MEMBERS_PATH = "member-metrics.json";

module.exports = async function handler(request, response) {
  return handleFreshness(request, response, { get });
};

async function handleFreshness(request, response, deps) {
  response.setHeader("Cache-Control", "private, no-store");
  response.setHeader("Access-Control-Allow-Origin", "*");
  response.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");

  if (request.method === "OPTIONS") {
    response.status(204).end();
    return;
  }
  if (request.method !== "GET") {
    response.status(405).json({ error: "Only GET is supported" });
    return;
  }

  const denied = freshnessAuthError(request);
  if (denied) {
    response.status(denied.statusCode).json({ error: denied.message });
    return;
  }

  const read = deps?.get || get;
  const now = deps?.now || new Date();
  const currentMonth = sydneyMonthKey(now);
  const [weekly, fitness, pos, members, pending] = await Promise.all([
    readJson(read, WEEKLY_PATH),
    readJson(read, FITNESS_PATH),
    readJson(read, POS_PATH),
    readJson(read, MEMBERS_PATH),
    readJson(read, pendingStoragePath({ monthKey: currentMonth }))
  ]);

  response.status(200).json(buildFreshnessReport({
    weekly,
    fitness,
    pos,
    members,
    pending,
    now
  }));
}

function freshnessAuthError(request) {
  const secret = process.env.FRESHNESS_SECRET || "";
  if (!secret) {
    const error = new Error("FRESHNESS_SECRET is not configured");
    error.statusCode = 503;
    return error;
  }
  const header = request.headers?.authorization || request.headers?.Authorization || "";
  const match = String(header).match(/^Bearer\s+(.+)$/i);
  const token = match ? match[1].trim() : "";
  if (!token || !safeEqual(token, secret)) {
    const error = new Error("Not authorised");
    error.statusCode = 401;
    return error;
  }
  return null;
}

function buildFreshnessReport({ weekly, fitness, pos, members, pending, now = new Date() }) {
  const currentMonth = sydneyMonthKey(now);
  const publishedClubs = members?.monthKey === currentMonth ? clubsForMonth(members, currentMonth) : [];
  const pendingClubs = clubsForMonth(pending, currentMonth);
  const publishedComplete = publishedClubs.length === CLUBS.length
    && !publishedClubs.some((row) => row.warning || row.fallback);
  const present = new Set([
    ...(publishedComplete ? publishedClubs : []),
    ...pendingClubs
  ].map((row) => row.club));
  const missingClubs = publishedComplete ? [] : CLUBS.filter((club) => !present.has(club));

  return {
    generatedAt: now.toISOString(),
    weeklyRevenue: datasetStatus(weekly),
    fitness: datasetStatus(fitness),
    pos: datasetStatus(pos),
    members: {
      updated: members?.updated || null,
      dataAsAt: members?.dataAsAt || null,
      status: !members ? "missing" : publishedComplete ? "ok" : "pending",
      clubs: (members?.clubs || []).filter((row) => row?.club).map((row) => ({
        club: row.club,
        dateTo: row.dateTo || members?.dateTo || null
      })),
      currentMonth,
      pending: !publishedComplete,
      missingClubs
    }
  };
}

function datasetStatus(payload) {
  if (!payload || typeof payload !== "object") return { updated: null, status: "missing" };
  return { updated: payload.updated || null, status: "ok" };
}

function sydneyMonthKey(date) {
  const parts = new Intl.DateTimeFormat("en-AU", {
    timeZone: "Australia/Sydney",
    year: "numeric",
    month: "2-digit"
  }).formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  return `${year}-${month}`;
}

async function readJson(read, path) {
  const result = await read(path, { access: "private", useCache: false }).catch(() => null);
  if (!result || result.statusCode !== 200) return null;
  if (Object.prototype.hasOwnProperty.call(result, "json") && !result.stream) return result.json;
  if (!result.stream) return null;
  return new Response(result.stream).json();
}

function safeEqual(provided, expected) {
  const left = Buffer.from(String(provided));
  const right = Buffer.from(String(expected));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

module.exports.handleFreshness = handleFreshness;
module.exports.buildFreshnessReport = buildFreshnessReport;
module.exports.freshnessAuthError = freshnessAuthError;
