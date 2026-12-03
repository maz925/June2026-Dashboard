#!/usr/bin/env node
// Upload the private P&L cost model to Vercel Blob.
// Keep the JSON file outside this repository. This script refuses a path inside the repo.
//
//   BLOB_READ_WRITE_TOKEN=... node scripts/upload-pnl-cost-model.js /absolute/path/pnl-cost-model.json
//
// The file shape is { asAt, sourceNote?, sets: [{ effectiveFrom, notes?, clubs: { Club: { fixedCashWeekly, depreciationWeekly, variablePct } } }], operating? }.
// variablePct is a share of revenue, from 0 up to but not including 1.
// Optional operating holds owner P&L inputs. See README.md. Keep amounts out of this repository.

const fs = require("fs");
const path = require("path");
const { put } = require("@vercel/blob");
const { validateCostModel } = require("../pnl-logic");
const { validateOperating } = require("../pnl-operating");
const { STORAGE_PATH } = require("../api/pnl-cost-model");

async function main() {
  const file = process.argv[2] || process.env.PNL_COST_MODEL_FILE || "";
  if (!file) {
    console.error("Pass the JSON file path. Do not put that file in the git repo.");
    process.exit(1);
  }
  const absolute = path.resolve(file);
  const repo = path.resolve(__dirname, "..");
  if (absolute === repo || absolute.startsWith(`${repo}${path.sep}`)) {
    console.error("Refusing to read a cost model from inside the git repository.");
    process.exit(1);
  }
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    console.error("BLOB_READ_WRITE_TOKEN is not set. Create a read-write token in the Vercel Blob store, then run this command again.");
    process.exit(1);
  }
  const parsed = JSON.parse(fs.readFileSync(absolute, "utf8"));
  const validated = validateCostModel(parsed);
  if (!validated.ok) {
    console.error(validated.errors[0] || "Cost model is invalid");
    process.exit(1);
  }
  if (parsed.operating != null) {
    const operating = validateOperating(parsed.operating);
    if (!operating.ok) {
      console.error(operating.errors[0] || "Owner inputs are invalid");
      process.exit(1);
    }
    validated.model.operating = operating.operating;
  }
  await put(STORAGE_PATH, JSON.stringify(validated.model), {
    access: "private",
    allowOverwrite: true,
    contentType: "application/json",
    token: process.env.BLOB_READ_WRITE_TOKEN
  });
  const clubs = Object.keys(validated.model.sets[0]?.clubs || {});
  console.log(`Stored ${STORAGE_PATH}.`);
  console.log(`As at ${validated.model.asAt}. Periods: ${validated.model.sets.map((set) => set.effectiveFrom).join(", ")}.`);
  console.log(`Clubs: ${clubs.join(", ")}.`);
  if (validated.model.operating) console.log("Owner inputs included.");
}

main().catch((error) => {
  console.error(error.message || "Upload failed");
  process.exit(1);
});
