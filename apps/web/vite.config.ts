import { copyFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'

const resolve = createRequire(import.meta.url).resolve
export default defineConfig({ plugins: [react(), tailwind(), {
  name: 'private-api-docs',
  writeBundle() {
    for (const asset of ['swagger-ui-bundle.js', 'swagger-ui.css']) {
      copyFileSync(resolve(`swagger-ui-dist/${asset}`), `dist/${asset}`)
    }
    for (const asset of ['swagger.html', 'ui.js']) copyFileSync(asset, `dist/${asset}`)
  },
}] })
