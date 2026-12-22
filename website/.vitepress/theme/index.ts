import type { Theme } from 'vitepress'
import DefaultTheme from 'vitepress/theme'
import { h } from 'vue'
import 'virtual:group-icons.css'
import BoundaryDiagram from './components/BoundaryDiagram.vue'
import FrontDoors from './components/FrontDoors.vue'
import HeroDemo from './components/HeroDemo.vue'
import HeroInstall from './components/HeroInstall.vue'
import ProofCards from './components/ProofCards.vue'
import SiteVersion from './components/SiteVersion.vue'
import SupportLine from './components/SupportLine.vue'
import UnreleasedNote from './components/UnreleasedNote.vue'
import './custom.css'

export default {
  extends: DefaultTheme,
  // The hero's install command and supported versions sit under its buttons, and a real
  // test with its run output fills its second column. The version the site describes is
  // beside its name.
  Layout: () =>
    h(DefaultTheme.Layout, null, {
      'nav-bar-title-after': () => h(SiteVersion),
      'doc-before': () => h(UnreleasedNote),
      'home-hero-before': () => h(UnreleasedNote, { class: 'on-home' }),
      'home-hero-actions-after': () => [h(HeroInstall), h(SupportLine)],
      'home-hero-image': () => h(HeroDemo),
    }),
  enhanceApp({ app }) {
    app.component('FrontDoors', FrontDoors)
    app.component('BoundaryDiagram', BoundaryDiagram)
    app.component('ProofCards', ProofCards)
  },
} satisfies Theme
