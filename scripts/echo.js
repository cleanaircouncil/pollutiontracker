import sanity, { idSafe, toISODate } from "./sanity.js";

const kinds = {
  CAA: "Air",
  CWA: "Water",
  RCRA: "Waste",
  EPCRA: "Chemical",
  CERCLA: "Hazardous",
  TSCA: "Toxins"
}

export const EchoStatus = {
  VALID: "Valid",
  VIOLATION: "Violation",
  TERMINATED: "Terminated"
}

const epaCall = ( id ) => `https://echodata.epa.gov/echo/dfr_rest_services.get_dfr?p_id=${id}&p_echo=Y`

const getStatus = (status) => {
  if( ["Terminated Permit"].includes(status) )
    return EchoStatus.TERMINATED;
  else if( ["High Priority Violation", "Violation w/in 1 Year", "Violation Identified"].includes(status) )
    return EchoStatus.VIOLATION;
  else
    return EchoStatus.VALID;
}


async function fetchEPADataForUrl(url) {
  try {
    const id = url.replace(/.*fid=(\d*).*/, "$1");
    const request = epaCall(id);
    const response = await fetch(request);
    const json = await response.json();

    if( json?.Results?.Error ) 
      throw new Error( JSON.stringify(json?.Results?.Error, null, 2) )

    const permits = json?.Results?.EnforcementComplianceSummaries?.Summaries?.map( summary => ({
      Name: `${id}--${summary.Statute}`,
      Statute: summary.Statute,
      Status: getStatus( summary.CurrentStatus ),
      Penalties: summary.TotalPenalties ? parseFloat(summary.TotalPenalties.replace(/[^\d]*/g, '')) : 0,
      "Status Text": summary.CurrentStatus || "In Compliance",
      "Last Inspection": summary.LastInspection,
      "Last Scraped": new Date().toLocaleDateString("en-US")
    }))

    return permits || null;
  } catch(e) {
    console.log( e )
    return undefined;
  }
}


async function updateEchoTable(facility) {
  console.log( `🏭 ${facility.company_name.trim()}`);

  if( !facility.epa_link ) 
    return;

  console.log(`  🔗 Getting permit data from EPA...`);
  const epaData = await fetchEPADataForUrl(facility.epa_link);
  if( !epaData?.length )
    return;

  const records = epaData.map( fields => ({
    _id: `echo-${idSafe(fields.Name)}`,
    _type: "echoCompliance",
    name: fields.Name,
    facility: { _type: "reference", _ref: facility._id },
    statute: fields.Statute,
    status: fields.Status,
    statusText: fields["Status Text"],
    penalties: fields.Penalties,
    lastInspection: toISODate(fields["Last Inspection"]),
    lastScraped: toISODate(fields["Last Scraped"])
  }) );

  

  console.log(`  ⬆️  Pushing ${records.length} record(s) to Sanity...`);

  const transaction = sanity.transaction();
  records.forEach( record => transaction.createOrReplace(record) );
  await transaction.commit();

  await new Promise((res) => setTimeout(res, (Math.random() * 4000 + 1000)));
}



export async function runScrape() {
  const facilities = await sanity.fetch(`*[_type == "facility"]{ _id, "company_name": companyName, "epa_link": epaLink }`);
  for( const facility of facilities ) {
    try {
      await updateEchoTable(facility);
    } catch(e) {
      console.log( e );
    }
  }
}