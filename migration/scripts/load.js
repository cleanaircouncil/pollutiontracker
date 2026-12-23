// Loads migration/transformed/documents.json into Sanity.
//
//   node migration/scripts/load.js                  dry run: prints the plan, writes nothing
//   node migration/scripts/load.js --write          upload assets, then create documents
//   node migration/scripts/load.js --write --limit=2   only the first 2 facilities (by slug) + their ECHO/DEP
//   node migration/scripts/load.js --write --replace   overwrite documents that already exist
//
// Re-runnable: assets are remembered in migration/transformed/asset-map.json (and Sanity
// dedupes identical bytes), and without --replace existing documents are left alone, so
// editor changes made in the Studio are never overwritten by accident.
//
// Env: SANITY_TOKEN (Editor), AIRTABLE_TOKEN + AIRTABLE_BASE_ID (to refresh expired file URLs),
//      SANITY_PROJECT_ID / SANITY_DATASET (default ssgkgxra / production), UPLOAD_CONCURRENCY (default 3)
import "dotenv/config";
import fs from "fs";
import { Readable } from "stream";
import { createClient } from "@sanity/client";

const args = process.argv.slice(2);
const WRITE = args.includes("--write");
const REPLACE = args.includes("--replace");
const LIMIT = Number(args.find(a => a.startsWith("--limit="))?.split("=")[1] ?? Infinity);
const CONCURRENCY = Number(process.env.UPLOAD_CONCURRENCY ?? 3);
const projectId = process.env.SANITY_PROJECT_ID ?? "ssgkgxra";
const dataset = process.env.SANITY_DATASET ?? "production";

const DIR = new URL("../transformed/", import.meta.url);
const MAP_FILE = new URL("asset-map.json", DIR);
const { facilities: allFacilities, echo: allEcho, dep: allDep } = JSON.parse(fs.readFileSync(new URL("documents.json", DIR), "utf8"));
const assetMap = fs.existsSync(MAP_FILE) ? JSON.parse(fs.readFileSync(MAP_FILE, "utf8")) : {}; // attId -> asset _id

const sleep = ms => new Promise(r => setTimeout(r, ms));
const gb = n => (n / 1e9).toFixed(2) + " GB";

// ---- select ----
const facilities = [...allFacilities].sort((a, b) => a.slug.current.localeCompare(b.slug.current)).slice(0, LIMIT);
const ids = new Set(facilities.map(f => f._id));
const echo = allEcho.filter(d => ids.has(d.facility._ref));
const dep = allDep.filter(d => ids.has(d.facility._ref));

const uploadsOf = f => [...(f.images ?? []), ...(f.attachments ?? []).flatMap(g => g.files)].map(x => x._upload);
const jobs = facilities.flatMap(uploadsOf);
const pending = jobs.filter(j => !assetMap[j.attId]);

console.log(`target   ${projectId}/${dataset}  (${WRITE ? "WRITE" : "dry run"}${REPLACE ? ", replace" : ""})`);
console.log(`docs     ${facilities.length} facilities, ${echo.length} echoCompliance, ${dep.length} depViolation`);
console.log(`assets   ${jobs.length} total (${gb(jobs.reduce((n, j) => n + j.size, 0))}); ${jobs.length - pending.length} already uploaded; ${pending.length} to upload (${gb(pending.reduce((n, j) => n + j.size, 0))})`);
if (!WRITE) { console.log("\nDry run only. Re-run with --write to apply."); process.exit(0); }

if (!process.env.SANITY_TOKEN) throw new Error("SANITY_TOKEN missing from .env");
const client = createClient({
  projectId, dataset, apiVersion: "2025-01-01", token: process.env.SANITY_TOKEN, useCdn: false,
  timeout: 2 * 60 * 60 * 1000, // multi-GB PDFs
});

// ---- Airtable URL refresh (file URLs expire after ~2h) ----
async function freshUrl(job) {
  const { AIRTABLE_TOKEN, AIRTABLE_BASE_ID } = process.env;
  const res = await fetch(`https://api.airtable.com/v0/${AIRTABLE_BASE_ID}/${encodeURIComponent(job.table)}/${job.recordId}`, {
    headers: { Authorization: `Bearer ${AIRTABLE_TOKEN}` },
  });
  if (!res.ok) throw new Error(`Airtable ${res.status} refreshing ${job.attId}`);
  const rec = await res.json();
  const att = (rec.fields[job.field] ?? []).find(a => a.id === job.attId);
  if (!att) throw new Error(`attachment ${job.attId} no longer on ${job.recordId}`);
  return att.url;
}

async function uploadOnce(job) {
  let res = await fetch(job.url);
  if (res.status === 403 || res.status === 410) {
    job.url = await freshUrl(job);
    res = await fetch(job.url);
  }
  if (!res.ok) throw new Error(`download ${res.status}`);
  const asset = await client.assets.upload(job.kind, Readable.fromWeb(res.body), {
    filename: job.filename,
    contentType: job.contentType,
  });
  return asset._id;
}

const failed = new Map(); // attId -> message
let done = 0, bytes = 0;
const totalPending = pending.length, totalBytes = pending.reduce((n, j) => n + j.size, 0);
async function uploadAll(list) {
  let i = 0;
  async function worker() {
    while (i < list.length) {
      const job = list[i++];
      for (let attempt = 1; ; attempt++) {
        try {
          assetMap[job.attId] = await uploadOnce(job);
          fs.writeFileSync(MAP_FILE, JSON.stringify(assetMap, null, 1));
          bytes += job.size;
          console.log(`[${++done}/${totalPending}] ✓ ${job.filename} (${gb(bytes)} / ${gb(totalBytes)})`);
          break;
        } catch (e) {
          if (attempt >= 3) {
            failed.set(job.attId, e.message);
            console.error(`[${++done}/${totalPending}] ✗ ${job.attId} ${job.filename}: ${e.message}`);
            break;
          }
          await sleep(2000 * 2 ** attempt);
        }
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
}

// ---- resolve placeholders ----
const assetRef = id => ({ _type: "reference", _ref: id });
function resolveFacility(f) {
  const doc = structuredClone(f);
  const fix = x => { const { _upload, ...rest } = x; return { ...rest, asset: assetRef(assetMap[_upload.attId]) }; };
  if (doc.images) doc.images = doc.images.map(fix);
  if (doc.attachments) doc.attachments = doc.attachments.map(g => ({ ...g, files: g.files.map(fix) }));
  return doc;
}

async function writeDocs(docs, label) {
  if (!docs.length) return;
  for (let i = 0; i < docs.length; i += 25) {
    const tx = client.transaction();
    for (const d of docs.slice(i, i + 25)) REPLACE ? tx.createOrReplace(d) : tx.createIfNotExists(d);
    await tx.commit({ visibility: "async" });
  }
  console.log(`wrote ${docs.length} ${label}`);
}

// ---- run ----
// One facility at a time: upload its files, then write it (and its ECHO/DEP rows) straight away.
// A facility is only written once every one of its files is uploaded, so a re-run can finish it.
const incomplete = [];
let n = 0;
for (const f of facilities) {
  const label = `(${++n}/${facilities.length}) ${f.slug.current}`;
  const todo = uploadsOf(f).filter(j => !assetMap[j.attId]);
  if (todo.length) { console.log(`\n${label}: uploading ${todo.length} file(s)`); await uploadAll(todo); }
  if (!uploadsOf(f).every(j => assetMap[j.attId])) {
    incomplete.push(f);
    console.error(`${label}: NOT written, missing uploads`);
    continue;
  }
  await writeDocs([resolveFacility(f)], `facility ${label}`);
  await writeDocs(echo.filter(d => d.facility._ref === f._id), "  echoCompliance");
  await writeDocs(dep.filter(d => d.facility._ref === f._id), "  depViolation");
}

if (incomplete.length) {
  console.error(`\n${incomplete.length} facilit${incomplete.length === 1 ? "y" : "ies"} NOT written (missing uploads): ${incomplete.map(f => f.slug.current).join(", ")}`);
  console.error(`${failed.size} failed upload(s). Re-run the same command to retry.`);
  process.exitCode = 1;
} else {
  console.log("\nDone.");
}
