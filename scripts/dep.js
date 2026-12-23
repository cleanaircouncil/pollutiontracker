import parse from "node-html-parser";
import sanity, { idSafe, toISODate } from "./sanity.js";
import depFetch from "./dep-fetch.js";

export default async function fetchDEPDataForURL(dep_link) {
  try {
    const response = await depFetch(dep_link);
    const page = await response.text();
    const html = parse.parse(page);
    const table = html.getElementById("ContentPlaceHolder2_gvSiteInpections");
    if( /No records matched/i.test(table.text) )
      return undefined;

    const rows = [...table.querySelectorAll("tr")];
    const inspections = rows.map( (row) => ({
      Name: row.childNodes[1].innerText.trim(),
      Date: row.childNodes[2].innerText.trim().replace(/(\d\d)\/(\d\d)\/(\d\d\d\d)/, "$3-$1-$2"),
      Type: row.childNodes[3].innerText.trim(),
      Results: row.childNodes[4].innerText.trim()
    }) )

    const violations = inspections.filter( inspection => inspection.Results.indexOf("View") >= 0 );

    const numYears = 10;
    const cutoffDate = `${ new Date().getFullYear() - numYears }-01-01`;
    const recentViolations = violations.filter( violation => violation.Date >= cutoffDate );
    
    if( !recentViolations.length > 0 )
      return undefined;

    return [{
      Name: dep_link.split("=").at(-1).trim(),
      "Violation Count": recentViolations.length,
      Since: recentViolations.at(-1).Date
    }]

  } catch(e) {
    console.log(e);
    return undefined;
  }
}


async function updateTable(facility) {
  console.log( `🏭 ${facility.company_name.trim()}`);

  if( !facility.dep_link ) 
    return;

  console.log(`  🔗 Getting facility data from DEP...`);
  const depData = await fetchDEPDataForURL(facility.dep_link.trim());

  if( !depData?.length )
    return;

  const records = depData.map( fields => ({
    _id: `dep-${idSafe(fields.Name)}`,
    _type: "depViolation",
    name: fields.Name,
    facility: { _type: "reference", _ref: facility._id },
    violationCount: fields["Violation Count"],
    since: toISODate(fields.Since)
  }) );

  

  console.log(`  ⬆️  Pushing ${records.length} record(s) to Sanity...`);

  const transaction = sanity.transaction();
  records.forEach( record => transaction.createOrReplace(record) );
  await transaction.commit();

  await new Promise((res) => setTimeout(res, (Math.random() * 4000 + 1000)));
}



export async function runScrape() {
  const facilities = await sanity.fetch(`*[_type == "facility"]{ _id, "company_name": companyName, "dep_link": depLink }`);
  for( const facility of facilities ) {
    try {
      await updateTable(facility);
    } catch(e) {
      console.log( e );
    }
  }
}