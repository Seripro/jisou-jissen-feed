import { defineConfig } from 'cf/config'
import * as entrypoint from './src/index.tsx' with { type: 'cf-worker' }

export default defineConfig({
  worker: {
    name: 'jisou-jissen-feed',
    entrypoint,
    compatibilityDate: '2026-12-23',
  },
})
