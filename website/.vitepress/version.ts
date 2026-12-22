// Which vitest-native a build of the site describes. The public site is built from the
// `docs/live` branch, a copy of the latest release (.github/scripts/live-docs.mjs). Vercel's
// preview of any other branch describes work that is not released.
import manifest from '../../packages/vitest-native/package.json'

export interface SiteVersion {
  label: string
  released: boolean
}

export function siteVersion(
  env: Record<string, string | undefined> = process.env,
  version: string = manifest.version,
): SiteVersion {
  const preview = env.VERCEL_ENV === 'preview' && env.VERCEL_GIT_COMMIT_REF !== 'docs/live'
  return preview ? { label: 'unreleased', released: false } : { label: `v${version}`, released: true }
}
