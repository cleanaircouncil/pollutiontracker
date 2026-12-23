import type {StructureResolver} from 'sanity/structure'

// Sidebar for editors: facilities down the left, click one to edit it.
// The scraper-managed tables are tucked away at the bottom, not part of everyday editing.
export const structure: StructureResolver = (S) =>
  S.list()
    .title('Pollution Tracker')
    .items([
      S.listItem()
        .title('Facilities')
        .schemaType('facility')
        .child(
          S.documentTypeList('facility')
            .title('Facilities')
            .defaultOrdering([{field: 'companyName', direction: 'asc'}]),
        ),
      S.divider(),
      S.listItem()
        .title('Auto-updated data')
        .child(
          S.list()
            .title('Auto-updated data')
            .items([
              S.documentTypeListItem('echoCompliance').title('EPA ECHO compliance'),
              S.documentTypeListItem('depViolation').title('PA DEP violations'),
            ]),
        ),
    ])
