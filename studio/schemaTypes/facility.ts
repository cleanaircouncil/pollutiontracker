import {defineArrayMember, defineField, defineType} from 'sanity'

export const facility = defineType({
  name: 'facility',
  title: 'Facility',
  type: 'document',
  fields: [
    defineField({
      name: 'companyName',
      title: 'Company name',
      type: 'string',
      validation: (rule) => rule.required(),
    }),
    defineField({
      name: 'slug',
      type: 'slug',
      options: {source: 'companyName', maxLength: 96},
      validation: (rule) => rule.required(),
    }),
    defineField({name: 'address', type: 'text', rows: 2}),
    defineField({
      name: 'latitude',
      type: 'number',
      validation: (rule) => rule.required().min(-90).max(90),
    }),
    defineField({
      name: 'longitude',
      type: 'number',
      validation: (rule) => rule.required().min(-180).max(180),
    }),
    defineField({name: 'description', type: 'text', rows: 3}),
    defineField({name: 'notes', type: 'richText'}),
    defineField({name: 'cleanAirNotes', title: 'Clean Air notes', type: 'richText'}),
    defineField({
      name: 'images',
      type: 'array',
      of: [
        defineArrayMember({
          type: 'image',
          options: {hotspot: true},
          fields: [defineField({name: 'alt', title: 'Alt text', type: 'string'})],
        }),
      ],
    }),
    defineField({
      name: 'attachments',
      type: 'array',
      of: [defineArrayMember({type: 'attachmentGroup'})],
    }),
    defineField({name: 'epaLink', title: 'EPA ECHO link', type: 'url'}),
    defineField({name: 'depLink', title: 'PA DEP eFACTS link', type: 'url'}),
    defineField({
      name: 'permitStatus',
      title: 'Permit status',
      type: 'string',
      options: {
        list: [
          'Approved',
          'Pending',
          'Open for Comment',
          'Application Submitted',
          'Renewal Application Submitted',
          'Withdrawn',
          'Denied',
          'Rescinded',
        ],
      },
    }),
    defineField({
      name: 'caseStatus',
      title: 'Case status',
      type: 'string',
      options: {list: ['New Deficiency Letter', 'New Violations']},
    }),
    defineField({name: 'openCommentBeginDate', title: 'Open comment begins', type: 'date'}),
    defineField({
      name: 'migration',
      type: 'object',
      description: 'Where this record came from. Not shown on the site.',
      readOnly: true,
      options: {collapsible: true, collapsed: true},
      fields: [
        defineField({name: 'airtableId', type: 'string'}),
        defineField({name: 'migratedAt', type: 'datetime'}),
      ],
    }),
  ],
  orderings: [
    {
      title: 'Company name',
      name: 'companyNameAsc',
      by: [{field: 'companyName', direction: 'asc'}],
    },
  ],
  preview: {
    select: {title: 'companyName', subtitle: 'address', media: 'images.0'},
  },
})
