import {defineArrayMember, defineField, defineType} from 'sanity'

// A titled set of documents on a facility (e.g. "Human Health Risk Assessment Report").
export const attachmentGroup = defineType({
  name: 'attachmentGroup',
  title: 'Attachment group',
  type: 'object',
  fields: [
    defineField({name: 'heading', type: 'string', validation: (rule) => rule.required()}),
    defineField({
      name: 'files',
      type: 'array',
      of: [
        defineArrayMember({
          type: 'file',
          fields: [
            defineField({
              name: 'filename',
              type: 'string',
              description: 'Name shown to readers. Leave empty to use the uploaded file name.',
            }),
          ],
        }),
      ],
      validation: (rule) => rule.required().min(1),
    }),
  ],
  preview: {
    select: {title: 'heading', files: 'files'},
    prepare: ({title, files}) => ({
      title,
      subtitle: `${files?.length ?? 0} file${files?.length === 1 ? '' : 's'}`,
    }),
  },
})
