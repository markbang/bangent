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
  plugins: [stylex.vite(), tanstackStart(), viteReact(), babel({ presets: [reactCompilerPreset()] })],
})
