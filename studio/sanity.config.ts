import {defineConfig} from 'sanity'
import {structureTool} from 'sanity/structure'
import {visionTool} from '@sanity/vision'
import {schemaTypes} from './schemaTypes'
import {structure} from './structure'

export default defineConfig({
  name: 'default',
  title: 'Pollution Tracker',

  projectId: 'ssgkgxra',
  dataset: 'production',

  plugins: [structureTool({structure}), visionTool()],

  schema: {
    types: schemaTypes,
    // Editors only ever create facilities; ECHO and DEP rows come from the scrapers.
    templates: (templates) => templates.filter(({schemaType}) => schemaType === 'facility'),
  },
})
