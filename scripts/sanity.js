import "dotenv/config";
import { createClient } from "@sanity/client";

// Write access: SANITY_TOKEN needs the Editor role. The scrapers only touch
// echoCompliance and depViolation documents.
const sanity = createClient({
  projectId: process.env.SANITY_PROJECT_ID ?? "ssgkgxra",
  dataset: process.env.SANITY_DATASET ?? "production",
  apiVersion: "2025-01-01",
  token: process.env.SANITY_TOKEN,
  useCdn: false
})

// Sanity document ids only allow letters, numbers, "." "_" and "-".
export function idSafe(value) {
  return String(value).trim().replace(/[^a-zA-Z0-9._-]/g, "_");
}

// The Studio's date fields want YYYY-MM-DD. EPA sends MM/DD/YYYY.
export function toISODate(value) {
  const us = String(value ?? "").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if( us )
    return `${us[3]}-${us[1].padStart(2, "0")}-${us[2].padStart(2, "0")}`;
  return /^\d{4}-\d{2}-\d{2}/.test(value ?? "") ? value.slice(0, 10) : undefined;
}

export default sanity;
