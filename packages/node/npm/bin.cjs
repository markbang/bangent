#!/usr/bin/env node
const zh = (process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || '').startsWith('zh')
if (!process.execve || !['darwin', 'linux'].includes(process.platform)) {
  process.stderr.write(zh ? '请在 Linux、macOS 或 WSL2 下使用 Node.js 22.19+ 或 24+。\n' : 'Use Node.js 22.19 or 24+ on Linux, macOS or WSL2.\n')
  process.exit(1)
}

const arch = process.arch === 'arm64' ? 'aarch64' : process.arch
const musl = process.platform === 'linux' && !process.report.getReport().header.glibcVersionRuntime
const runtime = `@oven/bun-${process.platform}-${arch}${musl ? '-musl' : ''}${arch === 'x64' ? '-baseline' : ''}`
let bun
try {
  bun = require.resolve(`${runtime}/bin/bun`)
} catch {
  process.stderr.write(zh ? `缺少 ${runtime}，请运行 npm install -g --include=optional bangent-node。\n` : `Missing ${runtime}. Run npm install -g --include=optional bangent-node.\n`)
  process.exit(1)
}

// Replace the launcher so the service manager, terminal and node.pid all see the same process.
process.execve(bun, [bun, '--no-install', '--no-env-file', '--config=/dev/null', `${__dirname}/dist/cli.js`, ...process.argv.slice(2)], process.env)
