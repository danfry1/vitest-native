<script setup lang="ts">
// On a build that is not the released docs, says so at the top of every page.
import { data } from '../../version.data'
</script>

<template>
  <p v-if="!data.released" class="unreleased">
    These docs describe changes that are not released yet.
    <a :href="data.site">Read the docs for the latest release</a>.
  </p>
</template>

<style scoped>
.unreleased {
  margin: 0 0 24px;
  padding: 12px 16px;
  border-radius: 8px;
  font-size: 14px;
  line-height: 1.6;
  background: var(--vp-c-bg-soft);
}
/* The home page has no column around it. */
.unreleased.on-home {
  max-width: 1152px;
  margin: 24px;
}
@media (min-width: 1248px) {
  .unreleased.on-home {
    margin: 24px auto;
  }
}
.unreleased a {
  color: var(--vp-c-brand-1);
  text-decoration: underline;
}
</style>
