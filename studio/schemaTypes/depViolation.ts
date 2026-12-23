import {defineField, defineType} from 'sanity'

// One row per DEP facility, written by scripts/dep.js. _id is `dep-<name>`.
export const depViolation = defineType({
  name: 'depViolation',
  title: 'PA DEP violations',
  type: 'document',
  readOnly: true,
  fields: [
    defineField({
      name: 'name',
      type: 'string',
      description: 'DEP facility id, the upsert key.',
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: 'facility',
      type: 'reference',
      to: [{type: 'facility'}],
      validation: (rule) => rule.required(),
    }),
    defineField({name: 'violationCount', title: 'Violation count', type: 'number'}),
    defineField({name: 'since', type: 'date', description: 'Date of the earliest violation in the window'}),
  ],
  preview: {
    select: {title: 'name', count: 'violationCount'},
    prepare: ({title, count}) => ({title, subtitle: `${count ?? 0} violations`}),
  },
})
