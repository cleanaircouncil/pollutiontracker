import {defineField, defineType} from 'sanity'

// One row per facility + statute, written by scripts/echo.js. _id is `echo-<name>`.
export const echoCompliance = defineType({
  name: 'echoCompliance',
  title: 'EPA ECHO compliance',
  type: 'document',
  readOnly: true,
  fields: [
    defineField({
      name: 'name',
      type: 'string',
      description: '<EPA facility id>--<statute>, the upsert key.',
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: 'facility',
      type: 'reference',
      to: [{type: 'facility'}],
      validation: (rule) => rule.required(),
    }),
    defineField({name: 'statute', type: 'string', description: 'CAA, CWA, RCRA, EPCRA, CERCLA, TSCA'}),
    defineField({
      name: 'status',
      type: 'string',
      options: {list: ['Valid', 'Violation', 'Terminated']},
    }),
    defineField({name: 'statusText', title: 'Status text', type: 'string'}),
    defineField({name: 'penalties', type: 'number', description: 'Total penalties, USD'}),
    defineField({name: 'lastInspection', title: 'Last inspection', type: 'date'}),
    defineField({name: 'lastScraped', title: 'Last scraped', type: 'date'}),
  ],
  preview: {
    select: {title: 'name', subtitle: 'status'},
  },
})
