import {defineCliConfig} from 'sanity/cli'

export default defineCliConfig({
  api: {
    projectId: 'ssgkgxra',
    dataset: 'production',
  },
  studioHost: 'pollutiontracker',
  deployment: {
    /**
     * Enable auto-updates for studios.
     * Learn more at https://www.sanity.io/docs/studio/latest-version-of-sanity#k47faf43faf56
     */
    appId: 'ukja2i1bg01forlfu1yqjucm',
    autoUpdates: true,
  },
})
