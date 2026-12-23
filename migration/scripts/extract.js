// Snapshots the four Airtable tables to migration/extracted/*.json (read-only).
//   node migration/scripts/extract.js
// Attachment URLs inside the snapshot expire after ~2h, so run load.js soon after.
import "dotenv/config";
import fs from "fs";

const { AIRTABLE_TOKEN, AIRTABLE_BASE_ID } = process.env;
if (!AIRTABLE_TOKEN || !AIRTABLE_BASE_ID) throw new Error("AIRTABLE_TOKEN and AIRTABLE_BASE_ID required");

const OUT = new URL("../extracted/", import.meta.url);
const TABLES = {
  facilities: "Facilities",
  attachments: "Attachments",
  echo: "tblz5YLpy4iRDNa7X",
  dep: "DEP Violations",
};

async function allRecords(table) {
  const records = [];
  let offset;
  do {
    const q = offset ? `?offset=${encodeURIComponent(offset)}` : "";
    const res = await fetch(`https://api.airtable.com/v0/${AIRTABLE_BASE_ID}/${encodeURIComponent(table)}${q}`, {
      headers: { Authorization: `Bearer ${AIRTABLE_TOKEN}` },
    });
    if (!res.ok) throw new Error(`Airtable ${res.status} ${table}: ${await res.text()}`);
    const page = await res.json();
    records.push(...page.records);
    offset = page.offset;
  } while (offset);
  return records;
}

fs.mkdirSync(OUT, { recursive: true });
for (const [key, table] of Object.entries(TABLES)) {
  const records = await allRecords(table);
  fs.writeFileSync(new URL(`${key}.json`, OUT), JSON.stringify(records, null, 2));
  console.log(`${key}: ${records.length} records`);
}
