// One-off: sets `filename` on every attachment file already in Sanity, from the Airtable name.
// (Sanity stores identical bytes once, so the asset only remembers the first upload's name.)
// Only sets that one field, so Studio edits to anything else are untouched.
//   node migration/scripts/backfill-filenames.js           dry run
//   node migration/scripts/backfill-filenames.js --write
import "dotenv/config";
import fs from "fs";
import { createClient } from "@sanity/client";

const WRITE = process.argv.includes("--write");
const { facilities } = JSON.parse(fs.readFileSync(new URL("../transformed/documents.json", import.meta.url), "utf8"));

const client = createClient({
  projectId: process.env.SANITY_PROJECT_ID ?? "ssgkgxra",
  dataset: process.env.SANITY_DATASET ?? "production",
  apiVersion: "2025-01-01",
  token: process.env.SANITY_TOKEN,
  useCdn: false,
});

let n = 0;
for (const f of facilities) {
  const set = {};
  for (const g of f.attachments ?? [])
    for (const file of g.files) set[`attachments[_key=="${g._key}"].files[_key=="${file._key}"].filename`] = file.filename;
  n += Object.keys(set).length;
  if (WRITE && Object.keys(set).length) await client.patch(f._id).set(set).commit({ visibility: "async" });
}
console.log(`${WRITE ? "set" : "would set"} filename on ${n} files across ${facilities.length} facilities`);
