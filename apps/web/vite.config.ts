import babel from '@rolldown/plugin-babel'
import stylex from '@stylexjs/unplugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact, { reactCompilerPreset } from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const apiPort = process.env.BANGENT_API_PORT ?? '3001'

export default defineConfig({
  // `/api` belongs to the Bun API process `bun dev` starts beside Vite (`packages/server/src/serve.ts`).
  server: { port: 3000, proxy: { '/api': { target: `http://127.0.0.1:${apiPort}` } } },
  ssr: { noExternal: ['@bangent/ui', '@bangent/sdk', '@bangent/protocol'] },
  // Keep stable runtime dependencies out of the entry chunk that names every route hash.
  environments: {
    client: {
      build: {
        rolldownOptions: {
          output: {
            codeSplitting: {
              groups: [
                { name: 'react', test: /\/node_modules\/(react|react-dom|scheduler)\// },
                // Auth pages need the shared input and preload helper, not the whole widget library.
                { name: 'shell', test: /\/src\/(routes\/__root|text-input)\.tsx$|vite\/preload-helper/ },
                { name: 'widgets', test: /\/packages\/ui\/src\/index\.ts$/ },
              ],
            },
          },
        },
      },
    },
  },
  plugins: [stylex.vite(), tanstackStart(), viteReact(), babel({ presets: [reactCompilerPreset()] })],
})
