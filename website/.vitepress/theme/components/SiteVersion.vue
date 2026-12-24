<script setup lang="ts">
// The version this build of the site describes, beside its name on every page.
import { data } from '../../version.data'
</script>

<template>
  <span class="site-version">{{ data.label }}</span>
</template>

<style scoped>
.site-version {
  margin-left: 8px;
  font-size: 12px;
  font-weight: 500;
  color: var(--vp-c-text-2);
}
</style>
