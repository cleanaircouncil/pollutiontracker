// Turns migration/extracted/*.json into Sanity-shaped documents (no network, no writes).
//   node migration/scripts/transform.js
// Output: migration/transformed/documents.json + report.json
//
// Files and images are emitted as `_upload` placeholders; load.js uploads them and swaps
// each placeholder for a real asset reference.
import fs from "fs";
import { markdownToPortableText } from "@portabletext/markdown";
import { slugify } from "../../scripts/html.js";

const IN = new URL("../extracted/", import.meta.url);
const OUT = new URL("../transformed/", import.meta.url);
const read = name => JSON.parse(fs.readFileSync(new URL(`${name}.json`, IN), "utf8"));

const report = { warnings: [], skipped: [], counts: {} };
const warn = (kind, id, message) => report.warnings.push({ kind, id, message });
const skip = (kind, id, reason) => report.skipped.push({ kind, id, reason });

const str = v => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const drop = obj => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null));

// Allowed styles in studio/schemaTypes/richText.ts: normal, h3, h4, blockquote.
const STYLE = { h1: "h3", h2: "h3", h3: "h3", h4: "h4", h5: "h4", h6: "h4" };

function richText(markdown, where) {
  const md = str(markdown);
  if (!md) return undefined;
  let n = 0;
  const blocks = markdownToPortableText(md, {
    keyGenerator: () => `k${(n++).toString(36)}`,
    onDegradation: ({ message }) => warn("richtext", where, message),
  });
  for (const b of blocks) if (b.style && STYLE[b.style]) b.style = STYLE[b.style];
  return blocks.length ? blocks : undefined;
}

const upload = (kind, att, table, recordId, field) => ({
  _type: kind,
  _key: att.id,
  ...(kind === "file" ? { filename: att.filename } : {}),
  _upload: { kind, url: att.url, filename: att.filename, size: att.size, contentType: att.type, table, recordId, field, attId: att.id },
});

const facilityId = recId => `facility-${recId}`;
const ref = recId => ({ _type: "reference", _ref: facilityId(recId) });

const facilityRecords = read("facilities");
const attachmentRecords = new Map(read("attachments").map(r => [r.id, r]));
const echoRecords = read("echo");
const depRecords = read("dep");
const migratedAt = new Date().toISOString();

// ---- facilities ----
const linkedAttachments = new Set();
const facilities = facilityRecords.map(rec => {
  const f = rec.fields;
  const name = str(f["Company Name"]);

  const attachments = (f.Attachments ?? []).flatMap(attRecId => {
    const group = attachmentRecords.get(attRecId);
    if (!group) { warn("attachments", rec.id, `linked attachment record ${attRecId} not found`); return []; }
    linkedAttachments.add(attRecId);
    const files = (group.fields.Attachments ?? []).map(a => upload("file", a, "Attachments", group.id, "Attachments"));
    if (!files.length) { skip("attachmentGroup", group.id, `empty group on ${name}`); return []; }
    let heading = str(group.fields.Heading);
    if (!heading) { heading = "Documents"; warn("attachments", group.id, `no heading on ${name}; used "Documents"`); }
    return [{ _type: "attachmentGroup", _key: group.id, heading, files }];
  });

  const images = (f.Image ?? []).map(a => upload("image", a, "Facilities", rec.id, "Image"));

  return drop({
    _id: facilityId(rec.id),
    _type: "facility",
    companyName: name,
    slug: name ? { _type: "slug", current: slugify(name) } : undefined,
    address: str(f.Address),
    latitude: f.Latitude,
    longitude: f.Longitude,
    description: str(f.Description),
    notes: richText(f.Notes, `${name} notes`),
    cleanAirNotes: richText(f["Clean Air Notes"], `${name} clean air notes`),
    images: images.length ? images : undefined,
    attachments: attachments.length ? attachments : undefined,
    epaLink: str(f["EPA Link"]),
    depLink: str(f["DEP Link"]),
    permitStatus: str(f["Permit Status"]),
    caseStatus: str(f["Case Status"]),
    openCommentBeginDate: str(f["Open Comment Begin Date"]),
    migration: { airtableId: rec.id, migratedAt },
  });
});

for (const [id, rec] of attachmentRecords) {
  if (!linkedAttachments.has(id)) {
    const n = rec.fields.Attachments?.length ?? 0;
    skip("attachmentGroup", id, `not linked from any facility (heading: ${rec.fields.Heading ?? "none"}, ${n} file${n === 1 ? "" : "s"})`);
  }
}

// ---- ECHO + DEP (scraper-managed) ----
const facilityIds = new Set(facilities.map(f => f._id));
const linkedFacility = rec => (rec.fields.Facility ?? []).map(facilityId).find(id => facilityIds.has(id));
const idSafe = s => String(s).trim().replace(/[^a-zA-Z0-9._-]/g, "_");

// Older scraper runs wrote some Names with a trailing space, which made the Airtable upsert
// create a second record. Keep the newest record per trimmed Name.
function newestByName(records, kind) {
  const best = new Map();
  for (const rec of records) {
    const key = String(rec.fields.Name ?? "").trim();
    const cur = best.get(key);
    if (!cur) best.set(key, rec);
    else {
      const [keep, lose] = rec.createdTime > cur.createdTime ? [rec, cur] : [cur, rec];
      best.set(key, keep);
      skip(kind, lose.id, `duplicate of ${keep.id} (Name "${key}"); kept the newer record`);
    }
  }
  return [...best.values()];
}

const echo = newestByName(echoRecords, "echoCompliance").flatMap(rec => {
  const f = rec.fields, fid = linkedFacility(rec);
  if (!fid || !str(f.Name)) { skip("echoCompliance", rec.id, "no facility or no Name"); return []; }
  return [drop({
    _id: `echo-${idSafe(f.Name)}`,
    _type: "echoCompliance",
    name: str(f.Name),
    facility: { _type: "reference", _ref: fid },
    statute: str(f.Statute),
    status: str(f.Status),
    statusText: str(f["Status Text"]),
    penalties: f.Penalties,
    lastInspection: str(f["Last Inspection"]),
    lastScraped: str(f["Last Scraped"]),
  })];
});

const dep = newestByName(depRecords, "depViolation").flatMap(rec => {
  const f = rec.fields, fid = linkedFacility(rec);
  if (!fid || f.Name == null) { skip("depViolation", rec.id, "no facility or no Name"); return []; }
  return [drop({
    _id: `dep-${idSafe(f.Name)}`,
    _type: "depViolation",
    name: String(f.Name).trim(),
    facility: { _type: "reference", _ref: fid },
    violationCount: f["Violation Count"],
    since: str(f.Since),
  })];
});

// ---- validation (Studio rules don't run on API writes) ----
const errors = [];
const slugs = new Map();
for (const f of facilities) {
  if (!f.companyName) errors.push(`${f._id}: missing companyName`);
  if (typeof f.latitude !== "number" || typeof f.longitude !== "number") errors.push(`${f._id}: bad coordinates`);
  const s = f.slug?.current;
  if (!s) errors.push(`${f._id}: missing slug`);
  else if (slugs.has(s)) errors.push(`duplicate slug "${s}": ${slugs.get(s)} and ${f._id}`);
  else slugs.set(s, f._id);
}
const allIds = [...facilities, ...echo, ...dep].map(d => d._id);
if (new Set(allIds).size !== allIds.length) errors.push("duplicate _id values across documents");

report.counts = {
  facilities: facilities.length,
  attachmentGroups: facilities.reduce((n, f) => n + (f.attachments?.length ?? 0), 0),
  files: facilities.reduce((n, f) => n + (f.attachments ?? []).reduce((m, g) => m + g.files.length, 0), 0),
  images: facilities.reduce((n, f) => n + (f.images?.length ?? 0), 0),
  echoCompliance: echo.length,
  depViolations: dep.length,
};
report.errors = errors;

fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(new URL("documents.json", OUT), JSON.stringify({ facilities, echo, dep }, null, 2));
fs.writeFileSync(new URL("report.json", OUT), JSON.stringify(report, null, 2));

console.log("counts  ", report.counts);
console.log("skipped ", report.skipped.length);
for (const s of report.skipped) console.log(`  - ${s.kind} ${s.id}: ${s.reason}`);
console.log("warnings", report.warnings.length);
for (const w of report.warnings) console.log(`  - ${w.kind} ${w.id}: ${w.message}`);
console.log("errors  ", errors.length);
for (const e of errors) console.log(`  - ${e}`);
if (errors.length) process.exitCode = 1;
