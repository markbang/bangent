import stylex from '@stylexjs/unplugin'
import { tanstackStart } from '@tanstack/react-start/plugin/vite'
import viteReact from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  server: { port: 3000 },
  ssr: { noExternal: ['@bangent/ui'] },
  plugins: [stylex.vite(), tanstackStart(), viteReact()],
})
