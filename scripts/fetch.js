import fs from "fs";
import "dotenv/config";
import { createClient } from "@sanity/client";
import { toHTML } from "@portabletext/to-html";
import * as turf from "@turf/turf";

const sanity = createClient({
  projectId: process.env.SANITY_PROJECT_ID ?? "ssgkgxra",
  dataset: process.env.SANITY_DATASET ?? "production",
  apiVersion: "2025-01-01",
  useCdn: false
})


const data = {
  facilities: [

  ]
}

export const EchoStatus = {
  VALID: "Valid",
  VIOLATION: "Violation",
  TERMINATED: "Terminated"
}

// Everything a facility page needs in one request. Keys are aliased to the same
// snake_case names the Airtable version produced, so data.json keeps its shape.
const query = `*[_type == "facility"]{
  _id,
  "company_name": companyName,
  "slug": slug.current,
  address,
  latitude,
  longitude,
  description,
  notes,
  "clean_air_notes": cleanAirNotes,
  "image": images[]{
    "url": asset->url
  },
  "attachments": attachments[]{
    heading,
    "attachments": files[]{
      "url": asset->url,
      "filename": coalesce(filename, asset->originalFilename),
      "size": asset->size,
      "type": asset->mimeType
    }
  },
  "epa_link": epaLink,
  "dep_link": depLink,
  "permit_status": permitStatus,
  "case_status": caseStatus,
  "open_comment_begin_date": openCommentBeginDate,
  "echo_compliance": *[_type == "echoCompliance" && facility._ref == ^._id] | order(name asc){
    status,
    "last_scraped": lastScraped,
    penalties,
    "last_inspection": lastInspection,
    "status_text": statusText,
    statute
  },
  "dep_violations": *[_type == "depViolation" && facility._ref == ^._id] | order(_updatedAt desc){
    "violation_count": violationCount,
    since
  }
}`;


// GROQ returns null for missing fields and [] for empty lists. The site checks for
// the presence of a key, so drop both, like Airtable did with empty fields.
export function jsonify(record) {
  const entries = Object.entries( record ).filter( ([, value]) => value != null && !(Array.isArray(value) && value.length == 0) );
  return Object.fromEntries(entries);
}


function recordToFacility(record) {
  const facility = jsonify(record);
  delete facility._id;

  console.log( `🏭 ${facility.company_name.trim()}`);

  if( facility.attachments ) {
    console.log(`  📎 Hydrating attachments from Sanity...`);
    facility.attachments = facility.attachments.map( group => jsonify(group) );
  }

  if( facility.echo_compliance ) {
    console.log(`  📋 Hydrating compliance data from EPA...`);
    facility.echo_compliance = facility.echo_compliance.map( permit => jsonify(permit) );
  }

  if( facility.dep_violations ) {
    console.log(`  🚨 Hydrating violation info from DEP...`);
    const dep = facility.dep_violations;
    facility.dep_violations = {
      violation_count: dep.at(0)?.violation_count,
      since: dep.at(0)?.since
    }
  }

  if( facility.clean_air_notes ) {
    facility.clean_air_notes = toHTML(facility.clean_air_notes);
    console.log(`  ✏️  Rendering Clean Air Notes to HTML...`);
  }

  if( facility.notes ) {
    facility.notes = toHTML(facility.notes);
    console.log(`  ✏️  Rendering Facility Notes to HTML...`);
  }

  if( facility.echo_compliance?.length > 0 && facility.echo_compliance.some( permit => permit.status == EchoStatus.VIOLATION ) )
    facility.alert = true;

  if( facility.echo_compliance?.length > 0 ) {
    const formatter = new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: "USD",
      maximumFractionDigits: 0
    });

    const totalPenalties = facility.echo_compliance.reduce( (sum, permit) => sum + permit.penalties, 0 );
    if (totalPenalties > 0 )
      facility.totalPenalties = formatter.format( totalPenalties );
  }

  return facility;
}

function produceMapData( data ) {
  console.log("🗺️  Producing map data...")

  const points = turf.featureCollection( data.facilities.map( facility => turf.point([ facility.longitude, facility.latitude ])));
  const bounds = turf.bbox(points);

  const result = {
    map: {
      bounds
    },
    facilities: data.facilities.map( ({company_name, latitude, longitude, alert, slug})=> ({company_name, latitude, longitude, alert, slug }))
  }

  return result;
}


console.log( "✈️  Querying Sanity...")

const facilities = await sanity.fetch( query );

data.facilities = facilities.map( record => recordToFacility(record) );
data.facilities.sort((a, b) => a.company_name.toLowerCase() < b.company_name.toLowerCase() ? -1 : 1 );

console.log( "💾 Writing data.json...")
fs.writeFileSync("./src/data/data.json", JSON.stringify( data, null, 2 ));

const mapData = produceMapData(data);
console.log( "💾 Writing map-data.json...")
fs.writeFileSync("./src/data/map-data.json", JSON.stringify( mapData ));

console.log("✅ Done!")
