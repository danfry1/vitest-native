// VitePress runs this loader at build time, in Node, and hands its result to the page.
import { SITE_URL } from './site.ts'
import { siteVersion } from './version.ts'

export default {
  load() {
    return { ...siteVersion(), site: SITE_URL }
  },
}
