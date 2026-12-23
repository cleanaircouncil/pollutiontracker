// Backs up Airtable attachments (streamed, never staged on disk) and record
// snapshots to a Google Shared Drive folder.
//
//   node scripts/backup.js --dry-run     list attachments + total size, upload nothing
//   node scripts/backup.js               upload anything not already in Drive
//   node scripts/backup.js --limit=20    stop after 20 uploads (for testing)
//
// Env (.env):
//   AIRTABLE_TOKEN, AIRTABLE_BASE_ID
//   GOOGLE_IMPERSONATE_SA         service account email to impersonate via your gcloud login (keyless), OR
//   GOOGLE_SERVICE_ACCOUNT_FILE   path to service-account JSON key
//   DRIVE_FOLDER_ID               folder inside a Shared Drive the service account is a member of
//   BACKUP_CONCURRENCY            optional, default 4
import "dotenv/config";
import fs from "fs";
import crypto from "crypto";
import { execFileSync } from "child_process";

const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
const LIMIT = Number(args.find(a => a.startsWith("--limit="))?.split("=")[1] ?? Infinity);
const CONCURRENCY = Number(process.env.BACKUP_CONCURRENCY ?? 4);

const { AIRTABLE_TOKEN, AIRTABLE_BASE_ID, GOOGLE_SERVICE_ACCOUNT_FILE, DRIVE_FOLDER_ID } = process.env;
if (!AIRTABLE_TOKEN || !AIRTABLE_BASE_ID) throw new Error("AIRTABLE_TOKEN and AIRTABLE_BASE_ID required");
const { GOOGLE_IMPERSONATE_SA } = process.env;
if (!DRY && ((!GOOGLE_SERVICE_ACCOUNT_FILE && !GOOGLE_IMPERSONATE_SA) || !DRIVE_FOLDER_ID)) {
  throw new Error("GOOGLE_IMPERSONATE_SA (or GOOGLE_SERVICE_ACCOUNT_FILE) and DRIVE_FOLDER_ID required (or use --dry-run)");
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const gb = n => (n / 1e9).toFixed(2) + " GB";
const safe = s => String(s).replace(/[\/\\:*?"<>|\x00-\x1f]/g, "_").slice(0, 150);

// ---------- Airtable ----------
const AT = `https://api.airtable.com/v0`;
const atHeaders = { Authorization: `Bearer ${AIRTABLE_TOKEN}` };

async function atGet(url) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: atHeaders });
    if (res.status === 429 || res.status >= 500) {
      if (attempt > 6) throw new Error(`Airtable ${res.status} ${url}`);
      await sleep(2000 * 2 ** attempt);
      continue;
    }
    if (!res.ok) throw new Error(`Airtable ${res.status} ${url}: ${await res.text()}`);
    return res.json();
  }
}

// Needs the schema.bases:read token scope. Without it, fall back to a known table list
// (BACKUP_TABLES, comma-separated names/ids) and detect attachment fields from record data.
async function getSchema() {
  try {
    const { tables } = await atGet(`${AT}/meta/bases/${AIRTABLE_BASE_ID}/tables`);
    return tables;
  } catch (e) {
    if (!String(e.message).includes("403")) throw e;
    const names = (process.env.BACKUP_TABLES ?? "Facilities,Attachments,tblz5YLpy4iRDNa7X,DEP Violations").split(",").map(s => s.trim());
    console.warn("No schema access (token lacks schema.bases:read); using tables:", names.join(", "));
    return names.map(n => ({ id: n, name: n, fields: null }));
  }
}

const isAttachment = v => Array.isArray(v) && v.length && v.every(a => a && typeof a === "object" && /^att/.test(a.id ?? "") && a.url);

async function* allRecords(tableId) {
  let offset;
  do {
    const q = offset ? `?offset=${encodeURIComponent(offset)}` : "";
    const page = await atGet(`${AT}/${AIRTABLE_BASE_ID}/${tableId}${q}`);
    yield* page.records;
    offset = page.offset;
  } while (offset);
}

// ---------- Google Drive (service account, no deps) ----------
let tokenCache = { value: null, exp: 0 };
async function driveToken() {
  if (tokenCache.value && Date.now() < tokenCache.exp - 60_000) return tokenCache.value;
  if (GOOGLE_IMPERSONATE_SA) {
    // Keyless: needs `gcloud auth login` and Token Creator on the SA. gcloud's own
    // --impersonate flag ignores scopes, so call the IAM Credentials API directly.
    const user = execFileSync("gcloud", ["auth", "print-access-token"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const res = await fetch(`https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${GOOGLE_IMPERSONATE_SA}:generateAccessToken`, {
      method: "POST",
      headers: { Authorization: `Bearer ${user}`, "Content-Type": "application/json" },
      body: JSON.stringify({ scope: ["https://www.googleapis.com/auth/drive"], lifetime: "3600s" }),
    });
    if (!res.ok) throw new Error(`impersonation failed ${res.status}: ${await res.text()}`);
    const j = await res.json();
    tokenCache = { value: j.accessToken, exp: Date.now() + 50 * 60_000 };
    return j.accessToken;
  }
  const key = JSON.parse(fs.readFileSync(GOOGLE_SERVICE_ACCOUNT_FILE, "utf8"));
  const b64 = o => Buffer.from(JSON.stringify(o)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64({ alg: "RS256", typ: "JWT" }) + "." + b64({
    iss: key.client_email,
    scope: "https://www.googleapis.com/auth/drive",
    aud: "https://oauth2.googleapis.com/token",
    iat: now, exp: now + 3600,
  });
  const sig = crypto.sign("RSA-SHA256", Buffer.from(unsigned), key.private_key).toString("base64url");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${sig}`,
    }),
  });
  if (!res.ok) throw new Error(`Google token ${res.status}: ${await res.text()}`);
  const j = await res.json();
  tokenCache = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return tokenCache.value;
}

async function gfetch(url, opts = {}, retries = 5) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, {
      ...opts,
      headers: { ...opts.headers, Authorization: `Bearer ${await driveToken()}` },
    });
    if ((res.status === 429 || res.status >= 500) && attempt < retries && !opts.duplex) {
      await sleep(1000 * 2 ** attempt);
      continue;
    }
    return res;
  }
}

const DRIVE = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";

// attId -> true for everything already backed up
async function listBackedUp() {
  const done = new Set();
  let pageToken;
  const folder = await (await gfetch(`${DRIVE}/files/${DRIVE_FOLDER_ID}?fields=driveId&supportsAllDrives=true`)).json();
  if (folder.error) throw new Error(`Drive folder lookup: ${folder.error.code} ${folder.error.message}`);
  if (!folder.driveId) throw new Error("DRIVE_FOLDER_ID is not inside a Shared Drive (or service account lacks access)");
  do {
    const params = new URLSearchParams({
      corpora: "allDrives", // works with folder-level sharing; no full Shared Drive membership needed
      includeItemsFromAllDrives: "true", supportsAllDrives: "true",
      q: "trashed=false and appProperties has { key='src' and value='airtable-attachment' }",
      fields: "nextPageToken,files(appProperties)", pageSize: "1000",
    });
    if (pageToken) params.set("pageToken", pageToken);
    const j = await (await gfetch(`${DRIVE}/files?${params}`)).json();
    if (j.error) throw new Error(`Drive list: ${JSON.stringify(j.error)}`);
    for (const f of j.files) done.add(f.appProperties.attId);
    pageToken = j.nextPageToken;
  } while (pageToken);
  return done;
}

const folderCache = new Map();
async function ensureFolder(name) {
  if (folderCache.has(name)) return folderCache.get(name);
  const p = (async () => {
    const q = `name='${name.replace(/'/g, "\\'")}' and '${DRIVE_FOLDER_ID}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`;
    const params = new URLSearchParams({ q, fields: "files(id)", supportsAllDrives: "true", includeItemsFromAllDrives: "true" });
    const found = await (await gfetch(`${DRIVE}/files?${params}`)).json();
    if (found.files?.[0]) return found.files[0].id;
    const res = await gfetch(`${DRIVE}/files?supportsAllDrives=true&fields=id`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder", parents: [DRIVE_FOLDER_ID] }),
    });
    return (await res.json()).id;
  })();
  folderCache.set(name, p);
  return p;
}

// Streams `body` (a web ReadableStream or Buffer) to Drive via a resumable session.
async function driveUpload({ name, parent, mimeType, size, body, appProperties }) {
  const init = await gfetch(`${UPLOAD}?uploadType=resumable&supportsAllDrives=true&fields=id,size`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Type": mimeType || "application/octet-stream",
      "X-Upload-Content-Length": String(size),
    },
    body: JSON.stringify({ name, parents: [parent], appProperties }),
  });
  if (!init.ok) throw new Error(`Drive init ${init.status}: ${await init.text()}`);
  const session = init.headers.get("location");
  const res = await fetch(session, {
    method: "PUT",
    headers: { "Content-Length": String(size), "Content-Type": mimeType || "application/octet-stream" },
    body, duplex: "half",
  });
  if (!res.ok) throw new Error(`Drive upload ${res.status}: ${await res.text()}`);
  const out = await res.json();
  if (Number(out.size) !== size) throw new Error(`size mismatch: sent ${size}, Drive has ${out.size}`);
  return out;
}

async function backupAttachmentOnce(att, tableName, recordId, fieldName) {
  // Airtable URLs expire ~2h; we're called right after listing so they're fresh.
  const src = await fetch(att.url);
  if (!src.ok) { src.body?.cancel().catch(() => {}); throw new Error(`download ${src.status}`); }
  const size = Number(src.headers.get("content-length") ?? att.size);
  if (size !== att.size) { src.body?.cancel().catch(() => {}); throw new Error(`content-length ${size} != airtable size ${att.size}`); }
  try {
    return await driveUpload({
      name: `${att.id}_${safe(att.filename)}`,
      parent: await ensureFolder(safe(tableName)),
      mimeType: att.type, size, body: src.body,
      appProperties: { src: "airtable-attachment", attId: att.id, recordId, field: fieldName.slice(0, 100), table: tableName.slice(0, 100) },
    });
  } catch (e) {
    src.body?.cancel().catch(() => {});
    throw e;
  }
}

// A stream body can't be replayed, so any failure (e.g. Drive resetting a pooled connection)
// means re-downloading from Airtable and starting a fresh upload session.
async function backupAttachment(att, tableName, recordId, fieldName) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await backupAttachmentOnce(att, tableName, recordId, fieldName);
    } catch (e) {
      if (attempt >= 4) throw e;
      await sleep(1000 * 2 ** attempt);
    }
  }
}

// ---------- main ----------
async function main() {
  console.log(DRY ? "DRY RUN — nothing will be uploaded" : "Backing up to Drive");
  const tables = await getSchema();
  const done = DRY && !GOOGLE_SERVICE_ACCOUNT_FILE && !GOOGLE_IMPERSONATE_SA ? new Set() : await listBackedUp();
  console.log(`${done.size} attachments already in Drive`);

  const queue = [];
  const snapshots = {};
  let totalBytes = 0, totalCount = 0, pendingBytes = 0;

  for (const table of tables) {
    const knownFields = table.fields?.filter(f => f.type === "multipleAttachments").map(f => f.name);
    const detected = new Set(knownFields ?? []);
    snapshots[table.name] = [];
    for await (const rec of allRecords(table.id)) {
      snapshots[table.name].push(rec.fields ? { id: rec.id, createdTime: rec.createdTime, fields: stripUrls(rec.fields) } : rec);
      const fields = knownFields ?? Object.keys(rec.fields).filter(k => isAttachment(rec.fields[k]));
      for (const f of fields) {
        detected.add(f);
        for (const att of rec.fields[f] ?? []) {
          totalBytes += att.size; totalCount++;
          if (done.has(att.id)) continue;
          pendingBytes += att.size;
          queue.push({ att, table: table.name, recordId: rec.id, field: f });
        }
      }
    }
    console.log(`  ${table.name}: ${snapshots[table.name].length} records, attachment fields: ${[...detected].join(", ") || "-"}`);
  }
  console.log(`Total: ${totalCount} attachments, ${gb(totalBytes)}. To upload: ${queue.length}, ${gb(pendingBytes)}`);
  if (DRY) return;

  // Fresh URLs matter: re-list is cheap relative to download time, but the queue is processed
  // promptly, and on a 403/410 we re-fetch the record for a new URL.
  let i = 0, ok = 0, failed = 0, uploadedBytes = 0;
  const work = queue.slice(0, LIMIT);
  async function worker() {
    while (i < work.length) {
      const job = work[i++];
      try {
        await withFreshUrl(job);
        await backupAttachment(job.att, job.table, job.recordId, job.field);
        ok++; uploadedBytes += job.att.size;
        console.log(`[${ok + failed}/${work.length}] ✓ ${job.table}/${job.att.filename} (${gb(uploadedBytes)} / ${gb(pendingBytes)})`);
      } catch (e) {
        failed++;
        console.error(`[${ok + failed}/${work.length}] ✗ ${job.att.id} ${job.att.filename}: ${e.message}`, process.env.DEBUG ? e.stack : "");
      }
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  // Record snapshot (metadata only, small)
  const stamp = new Date().toISOString().slice(0, 10);
  const snap = Buffer.from(JSON.stringify({ schema: tables, records: snapshots }, null, 1));
  await driveUpload({
    name: `airtable-records-${stamp}.json`, parent: await ensureFolder("_snapshots"),
    mimeType: "application/json", size: snap.length, body: snap, appProperties: { src: "airtable-snapshot" },
  });

  console.log(`Done: ${ok} uploaded, ${failed} failed.`);
  if (failed) process.exitCode = 1;
}

// Attachment URLs expire; refresh the record if the job has been queued a while.
const startedAt = Date.now();
async function withFreshUrl(job) {
  if (Date.now() - startedAt < 60 * 60 * 1000 && !job.stale) {
    // still within the first hour: URLs from listing are valid (~2h). Re-check after that.
  } else {
    const rec = await atGet(`${AT}/${AIRTABLE_BASE_ID}/${job.table}/${job.recordId}`);
    const fresh = (rec.fields[job.field] ?? []).find(a => a.id === job.att.id);
    if (!fresh) throw new Error("attachment no longer on record");
    job.att = fresh;
  }
}

// Airtable attachment URLs in snapshots are temporary and useless; drop them.
function stripUrls(fields) {
  return JSON.parse(JSON.stringify(fields, (k, v) => (k === "url" || k === "thumbnails" ? undefined : v)));
}

main().catch(e => { console.error(e); process.exit(1); });
